import type { IncomingMessage, ServerResponse } from "node:http";
import type Database from "better-sqlite3";
import { normalizeDomain } from "@simple-tunnel/protocol";
import type { RelayConfig } from "./config.js";
import type { TunnelRegistry } from "./tunnel-registry.js";
import type { Metrics } from "./metrics.js";
import {
  createToken,
  deleteToken,
  listTokens,
  setTokenEnabled,
} from "./authentication.js";
import {
  listPermanentReservations,
  releasePermanentReservation,
  reserveDomainPermanently,
} from "./domain-registry.js";
import { checkVerification, startVerification, type VerificationMethod } from "./domain-verification.js";
import { logger } from "./logger.js";

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

function isAuthorized(req: IncomingMessage, config: RelayConfig): boolean {
  if (!config.adminToken) return false;
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return false;
  return header.slice("Bearer ".length) === config.adminToken;
}

export async function handleAdminRequest(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { config: RelayConfig; db: Database.Database; registry: TunnelRegistry; metrics: Metrics }
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://internal");
  const { pathname } = url;
  const method = req.method ?? "GET";

  if (method === "GET" && pathname === "/health") {
    sendJson(res, 200, {
      status: "ok",
      activeAgents: ctx.registry.activeAgentCount,
      activeTunnels: ctx.registry.activeTunnelCount,
    });
    return;
  }

  if (!ctx.config.adminToken) {
    sendJson(res, 503, { error: "ADMIN_DISABLED", message: "ADMIN_TOKEN is not configured." });
    return;
  }

  if (!isAuthorized(req, ctx.config)) {
    sendJson(res, 401, { error: "UNAUTHORIZED", message: "Missing or invalid admin bearer token." });
    return;
  }

  try {
    if (method === "GET" && pathname === "/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(
        ctx.metrics.toPrometheusText(ctx.registry.activeAgentCount, ctx.registry.activeTunnelCount)
      );
      return;
    }

    if (method === "GET" && pathname === "/tunnels") {
      sendJson(
        res,
        200,
        ctx.registry.listActive().map((t) => ({
          tunnelId: t.tunnelId,
          tunnelName: t.tunnelName,
          assignedDomain: t.assignedDomain,
          tokenId: t.tokenId,
          status: t.status,
          connectedAt: t.connectedAt,
          lastHeartbeatAt: t.lastHeartbeatAt,
        }))
      );
      return;
    }

    if (method === "GET" && pathname === "/tokens") {
      sendJson(res, 200, listTokens(ctx.db));
      return;
    }

    if (method === "POST" && pathname === "/tokens") {
      const body = await readJsonBody(req);
      const allowedDomainPatterns = Array.isArray(body.allowedDomainPatterns)
        ? (body.allowedDomainPatterns as string[])
        : [];
      if (allowedDomainPatterns.length === 0) {
        sendJson(res, 400, { error: "INVALID_BODY", message: "allowedDomainPatterns is required." });
        return;
      }
      const created = createToken(ctx.db, {
        allowedDomainPatterns,
        maxConcurrentTunnels:
          typeof body.maxConcurrentTunnels === "number" ? body.maxConcurrentTunnels : undefined,
        expiresAt: typeof body.expiresAt === "string" ? new Date(body.expiresAt) : undefined,
        label: typeof body.label === "string" ? body.label : undefined,
      });
      sendJson(res, 201, { token: created.plaintext, ...created.token });
      return;
    }

    const tokenMatch = pathname.match(/^\/tokens\/([^/]+)$/);
    if (tokenMatch && method === "PATCH") {
      const body = await readJsonBody(req);
      if (typeof body.enabled !== "boolean") {
        sendJson(res, 400, { error: "INVALID_BODY", message: "enabled must be a boolean." });
        return;
      }
      const ok = setTokenEnabled(ctx.db, tokenMatch[1]!, body.enabled);
      sendJson(res, ok ? 200 : 404, { ok });
      return;
    }

    if (tokenMatch && method === "DELETE") {
      const ok = deleteToken(ctx.db, tokenMatch[1]!);
      sendJson(res, ok ? 200 : 404, { ok });
      return;
    }

    if (method === "GET" && pathname === "/domains") {
      sendJson(res, 200, listPermanentReservations(ctx.db));
      return;
    }

    const domainReserveMatch = pathname.match(/^\/domains\/([^/]+)\/reserve$/);
    if (domainReserveMatch && method === "POST") {
      const hostname = normalizeDomain(decodeURIComponent(domainReserveMatch[1]!));
      const body = await readJsonBody(req);
      if (typeof body.tokenId !== "string") {
        sendJson(res, 400, { error: "INVALID_BODY", message: "tokenId is required." });
        return;
      }
      reserveDomainPermanently(ctx.db, hostname, body.tokenId);
      sendJson(res, 200, { ok: true, hostname, tokenId: body.tokenId });
      return;
    }

    if (domainReserveMatch && method === "DELETE") {
      const hostname = normalizeDomain(decodeURIComponent(domainReserveMatch[1]!));
      const ok = releasePermanentReservation(ctx.db, hostname);
      sendJson(res, ok ? 200 : 404, { ok });
      return;
    }

    const verifyStartMatch = pathname.match(/^\/domains\/([^/]+)\/verify\/start$/);
    if (verifyStartMatch && method === "POST") {
      const hostname = decodeURIComponent(verifyStartMatch[1]!);
      const body = await readJsonBody(req);
      const method_ = body.method === "http" ? "http" : ("dns-txt" as VerificationMethod);
      if (typeof body.tokenId !== "string") {
        sendJson(res, 400, { error: "INVALID_BODY", message: "tokenId is required." });
        return;
      }
      const record = startVerification(ctx.db, hostname, body.tokenId, method_);
      sendJson(res, 200, record);
      return;
    }

    const verifyCheckMatch = pathname.match(/^\/domains\/([^/]+)\/verify\/check$/);
    if (verifyCheckMatch && method === "POST") {
      const hostname = decodeURIComponent(verifyCheckMatch[1]!);
      const result = await checkVerification(ctx.db, hostname);
      if (result.verified && result.record) {
        reserveDomainPermanently(ctx.db, result.record.hostname, result.record.token_id);
      }
      sendJson(res, 200, result);
      return;
    }

    sendJson(res, 404, { error: "NOT_FOUND", message: `No admin route for ${method} ${pathname}` });
  } catch (err) {
    logger.error("admin api error", { error: String(err) });
    sendJson(res, 500, { error: "INTERNAL_ERROR", message: "Unexpected admin API error." });
  }
}
