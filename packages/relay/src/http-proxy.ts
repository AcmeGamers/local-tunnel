import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HeaderMap, ErrorMessage, RelayToAgentMessage } from "@simple-tunnel/protocol";
import type { RelayConfig } from "./config.js";
import type { TunnelRegistry, ActiveTunnel } from "./tunnel-registry.js";
import type { Metrics } from "./metrics.js";
import type { RateLimiter } from "./rate-limiter.js";
import { isAuthorizedForTunnel, sendBasicAuthChallenge } from "./access-control.js";
import { logger } from "./logger.js";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

export function normalizeHostHeader(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  const host = rawHost.split(",")[0]?.trim().toLowerCase();
  if (!host) return null;
  return host.replace(/:\d+$/, "");
}

function sendToAgent(tunnel: ActiveTunnel, message: RelayToAgentMessage): void {
  if (tunnel.socket.readyState === tunnel.socket.OPEN) {
    tunnel.socket.send(JSON.stringify(message));
  }
}

function buildForwardHeaders(req: IncomingMessage, hostname: string): HeaderMap {
  const headers: HeaderMap = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  headers["x-forwarded-for"] = req.socket.remoteAddress ?? "";
  headers["x-forwarded-proto"] = "https";
  headers["x-forwarded-host"] = hostname;
  return headers;
}

function respondJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function handleHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  registry: TunnelRegistry,
  metrics: Metrics,
  config: RelayConfig,
  perTunnelRateLimiter: RateLimiter
): void {
  const hostname = normalizeHostHeader(req.headers.host);
  if (!hostname) {
    respondJson(res, 400, { error: "BAD_REQUEST", message: "Missing Host header." });
    return;
  }

  const tunnel = registry.getByDomain(hostname);
  if (!tunnel) {
    respondJson(res, 404, { error: "NOT_FOUND", message: `No tunnel is registered for "${hostname}".` });
    return;
  }

  if (tunnel.status !== "connected") {
    respondJson(res, 503, {
      error: "TUNNEL_OFFLINE",
      message: "The requested tunnel is not currently connected.",
    });
    return;
  }

  if (!isAuthorizedForTunnel(tunnel, req.headers.authorization)) {
    sendBasicAuthChallenge(res, hostname);
    return;
  }

  if (!perTunnelRateLimiter.allow(tunnel.tunnelId)) {
    respondJson(res, 429, { error: "RATE_LIMITED", message: "Too many requests to this tunnel. Slow down." });
    return;
  }

  if (metrics.activeHttpRequests >= config.maxGlobalConcurrentConnections) {
    respondJson(res, 503, { error: "TOO_MANY_CONNECTIONS", message: "The relay is at capacity. Try again shortly." });
    return;
  }

  if (tunnel.pendingRequests.size >= config.maxConcurrentRequestsPerTunnel) {
    respondJson(res, 429, {
      error: "TOO_MANY_CONNECTIONS",
      message: "This tunnel has too many concurrent in-flight requests.",
    });
    return;
  }

  const requestId = crypto.randomUUID();
  metrics.activeHttpRequests += 1;
  const startedAt = Date.now();

  const timeoutTimer = setTimeout(() => {
    const pending = tunnel.pendingRequests.get(requestId);
    if (!pending) return;
    if (!pending.responseStarted && !res.headersSent) {
      respondJson(res, 504, { error: "REQUEST_TIMEOUT", message: "The local application did not respond in time." });
    } else {
      res.destroy();
    }
    tunnel.pendingRequests.delete(requestId);
    metrics.activeHttpRequests -= 1;
    sendToAgent(tunnel, { type: "cancel-request", requestId });
  }, config.requestTimeoutMs);

  tunnel.pendingRequests.set(requestId, {
    res,
    timeoutTimer,
    startedAt,
    responseStarted: false,
  });

  sendToAgent(tunnel, {
    type: "request-start",
    requestId,
    method: req.method ?? "GET",
    path: req.url ?? "/",
    headers: buildForwardHeaders(req, hostname),
  });

  let bodyBytes = 0;
  let aborted = false;

  req.on("data", (chunk: Buffer) => {
    bodyBytes += chunk.length;
    if (bodyBytes > config.maxRequestBodyBytes) {
      aborted = true;
      req.destroy();
      return;
    }
    metrics.bytesUploaded += chunk.length;
    sendToAgent(tunnel, { type: "request-data", requestId, data: chunk.toString("base64") });
  });

  req.on("end", () => {
    if (aborted) return;
    sendToAgent(tunnel, { type: "request-end", requestId });
  });

  req.on("error", (err) => {
    logger.warn("public request stream error", { requestId, error: String(err) });
    finishRequest(tunnel, requestId, metrics);
    sendToAgent(tunnel, { type: "cancel-request", requestId });
  });

  res.on("close", () => {
    const pending = tunnel.pendingRequests.get(requestId);
    if (!pending) return;
    finishRequest(tunnel, requestId, metrics);
    sendToAgent(tunnel, { type: "cancel-request", requestId });
  });
}

function finishRequest(tunnel: ActiveTunnel, requestId: string, metrics: Metrics): void {
  const pending = tunnel.pendingRequests.get(requestId);
  if (!pending) return;
  clearTimeout(pending.timeoutTimer);
  tunnel.pendingRequests.delete(requestId);
  metrics.activeHttpRequests -= 1;
  metrics.recordRequestDuration(Date.now() - pending.startedAt);
}

export function onResponseStart(
  tunnel: ActiveTunnel,
  requestId: string,
  status: number,
  headers: HeaderMap
): void {
  const pending = tunnel.pendingRequests.get(requestId);
  if (!pending || pending.res.headersSent) return;
  pending.responseStarted = true;
  const outgoing: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    outgoing[key] = value;
  }
  pending.res.writeHead(status, outgoing);
}

export function onResponseData(
  tunnel: ActiveTunnel,
  requestId: string,
  data: string,
  metrics: Metrics
): void {
  const pending = tunnel.pendingRequests.get(requestId);
  if (!pending) return;
  const buffer = Buffer.from(data, "base64");
  metrics.bytesDownloaded += buffer.length;
  pending.res.write(buffer);
}

export function onResponseEnd(tunnel: ActiveTunnel, requestId: string, metrics: Metrics): void {
  const pending = tunnel.pendingRequests.get(requestId);
  if (!pending) return;
  pending.res.end();
  finishRequest(tunnel, requestId, metrics);
}

export function onAgentRequestError(
  tunnel: ActiveTunnel,
  message: ErrorMessage,
  metrics: Metrics
): void {
  if (!message.requestId) return;
  const pending = tunnel.pendingRequests.get(message.requestId);
  if (!pending) return;
  if (!pending.responseStarted && !pending.res.headersSent) {
    const status = message.code === "LOCAL_TARGET_UNAVAILABLE" ? 502 : 500;
    respondJson(pending.res, status, { error: message.code, message: message.message });
  } else {
    pending.res.destroy();
  }
  finishRequest(tunnel, message.requestId, metrics);
}
