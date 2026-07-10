import http from "node:http";
import crypto from "node:crypto";
import { WebSocketServer, type WebSocket } from "ws";
import {
  isSupportedProtocolVersion,
  parseProtocolMessage,
  type AgentToRelayMessage,
  type RegisterTunnelMessage,
} from "@simple-tunnel/protocol";
import { loadConfig } from "./config.js";
import { logger } from "./logger.js";
import { openDatabase, recordAuditEvent } from "./db.js";
import { ensureBootstrapToken, validateToken } from "./authentication.js";
import { decideDomain } from "./domain-registry.js";
import { TunnelRegistry, type ActiveTunnel } from "./tunnel-registry.js";
import { Metrics } from "./metrics.js";
import { RateLimiter } from "./rate-limiter.js";
import {
  handleHttpRequest,
  onAgentRequestError,
  onResponseData,
  onResponseEnd,
  onResponseStart,
} from "./http-proxy.js";
import {
  createPublicWebSocketServer,
  handlePublicUpgrade,
  onAgentWebSocketClose,
  onAgentWebSocketData,
} from "./websocket-proxy.js";
import { handleAdminRequest } from "./admin-api.js";

const REGISTRATION_TIMEOUT_MS = 10_000;

function main(): void {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const registry = new TunnelRegistry();
  const metrics = new Metrics();
  const perTunnelRateLimiter = new RateLimiter(config.rateLimitRequestsPerMinutePerTunnel, 60_000);
  const registerAttemptRateLimiter = new RateLimiter(
    config.rateLimitRegisterAttemptsPerMinutePerIp,
    60_000
  );
  setInterval(() => {
    perTunnelRateLimiter.sweep();
    registerAttemptRateLimiter.sweep();
  }, 60_000);

  if (!config.adminToken) {
    logger.warn("ADMIN_TOKEN is not set; the admin API is disabled");
  }

  if (config.bootstrapToken) {
    const result = ensureBootstrapToken(db, config.bootstrapToken, {
      allowedDomainPatterns: config.bootstrapTokenDomainPatterns,
      maxConcurrentTunnels: config.bootstrapTokenMaxTunnels,
      label: "bootstrap",
    });
    logger.info(result.created ? "bootstrap token created" : "bootstrap token verified", {
      tokenId: result.id,
      allowedDomainPatterns: config.bootstrapTokenDomainPatterns,
    });
  }

  // --- Public HTTP + WebSocket relay ---
  const publicServer = http.createServer(
    { maxHeaderSize: config.maxHeaderBytes },
    (req, res) => {
      handleHttpRequest(req, res, registry, metrics, config, perTunnelRateLimiter);
    }
  );
  publicServer.timeout = config.publicIdleTimeoutMs;
  publicServer.keepAliveTimeout = config.publicKeepAliveTimeoutMs;
  publicServer.headersTimeout = config.publicHeadersTimeoutMs;

  const publicWss = createPublicWebSocketServer(config.maxWsFrameBytes);
  publicServer.on("upgrade", (req, socket, head) => {
    handlePublicUpgrade(req, socket, head, publicWss, registry, metrics, config);
  });
  publicServer.listen(config.publicRelayPort, config.host, () => {
    logger.info("public relay listening", { host: config.host, port: config.publicRelayPort });
  });

  // --- Agent WebSocket endpoint ---
  const agentServer = http.createServer(
    { maxHeaderSize: config.maxHeaderBytes },
    (_req, res) => {
      res.writeHead(404).end();
    }
  );
  // The agent<->relay control channel wraps forwarded WS frames as base64 text inside a
  // JSON envelope (~1.4x the raw frame size), so it needs more headroom than the
  // public-facing per-frame limit, not the same value.
  const agentWss = new WebSocketServer({
    server: agentServer,
    path: "/connect",
    maxPayload: Math.max(config.maxWsFrameBytes * 2, 4_194_304),
  });
  agentWss.on("connection", (ws, req) =>
    handleAgentConnection(ws, req.socket.remoteAddress ?? "unknown", {
      config,
      db,
      registry,
      metrics,
      registerAttemptRateLimiter,
    })
  );
  agentServer.listen(config.agentRelayPort, config.host, () => {
    logger.info("agent relay listening", { host: config.host, port: config.agentRelayPort });
  });

  // --- Admin API ---
  const adminServer = http.createServer({ maxHeaderSize: config.maxHeaderBytes }, (req, res) => {
    void handleAdminRequest(req, res, { config, db, registry, metrics });
  });
  adminServer.listen(config.adminPort, "127.0.0.1", () => {
    logger.info("admin api listening", { host: "127.0.0.1", port: config.adminPort });
  });

  process.on("SIGTERM", () => shutdown());
  process.on("SIGINT", () => shutdown());

  function shutdown(): void {
    logger.info("shutting down");
    publicServer.close();
    agentServer.close();
    adminServer.close();
    db.close();
    process.exit(0);
  }
}

type ConnectionContext = {
  config: ReturnType<typeof loadConfig>;
  db: ReturnType<typeof openDatabase>;
  registry: TunnelRegistry;
  metrics: Metrics;
  registerAttemptRateLimiter: RateLimiter;
};

function handleAgentConnection(ws: WebSocket, remoteAddress: string, ctx: ConnectionContext): void {
  let tunnel: ActiveTunnel | undefined;
  let heartbeatInterval: NodeJS.Timeout | undefined;
  let watchdogInterval: NodeJS.Timeout | undefined;

  const registrationTimer = setTimeout(() => {
    if (!tunnel) {
      logger.warn("agent did not register in time");
      ws.close(1002, "registration timeout");
    }
  }, REGISTRATION_TIMEOUT_MS);

  ws.on("message", (raw) => {
    const message = parseProtocolMessage(raw.toString());
    if (!message) {
      logger.warn("received malformed protocol message");
      return;
    }

    if (!tunnel) {
      if (message.type === "register-tunnel") {
        clearTimeout(registrationTimer);
        tunnel = registerTunnel(ws, message, remoteAddress, ctx);
        if (tunnel) {
          heartbeatInterval = setInterval(() => {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
            }
          }, ctx.config.heartbeatIntervalMs);

          watchdogInterval = setInterval(() => {
            if (!tunnel) return;
            const idleMs = Date.now() - tunnel.lastHeartbeatAt.getTime();
            if (idleMs > ctx.config.heartbeatTimeoutMs) {
              logger.warn("agent heartbeat timeout, closing connection", { tunnelId: tunnel.tunnelId });
              ws.terminate();
            }
          }, ctx.config.heartbeatIntervalMs);
        }
      }
      return;
    }

    tunnel.lastHeartbeatAt = new Date();
    dispatchAgentMessage(tunnel, message as AgentToRelayMessage, ctx);
  });

  ws.on("close", () => {
    clearTimeout(registrationTimer);
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    if (watchdogInterval) clearInterval(watchdogInterval);
    if (tunnel) {
      logger.info("agent disconnected", { tunnelId: tunnel.tunnelId, tunnelName: tunnel.tunnelName });
      const tunnelId = tunnel.tunnelId;
      ctx.registry.markDisconnected(tunnelId, ctx.config.tunnelDisconnectGraceMs, (expiredId) => {
        ctx.registry.remove(expiredId);
        logger.info("tunnel removed after disconnect grace period", { tunnelId: expiredId });
      });
    }
  });

  ws.on("error", (err) => {
    logger.warn("agent socket error", { error: String(err) });
  });
}

function registerTunnel(
  ws: WebSocket,
  message: RegisterTunnelMessage,
  remoteAddress: string,
  ctx: ConnectionContext
): ActiveTunnel | undefined {
  if (!ctx.registerAttemptRateLimiter.allow(remoteAddress)) {
    send(ws, {
      type: "tunnel-rejected",
      code: "RATE_LIMITED",
      message: "Too many registration attempts from this address. Try again shortly.",
    });
    ws.close(1008, "rate limited");
    return undefined;
  }

  if (!isSupportedProtocolVersion(message.protocolVersion)) {
    send(ws, {
      type: "tunnel-rejected",
      code: "PROTOCOL_VERSION_MISMATCH",
      message: "Unsupported protocol version.",
    });
    ws.close(1002, "protocol version mismatch");
    return undefined;
  }

  const validation = validateToken(ctx.db, message.token);
  if (!validation.ok) {
    ctx.metrics.authenticationFailures += 1;
    send(ws, { type: "tunnel-rejected", code: validation.code, message: "Authentication failed." });
    ws.close(1008, "authentication failed");
    return undefined;
  }
  const { token } = validation;

  if (ctx.registry.countForToken(token.id) >= token.maxConcurrentTunnels) {
    send(ws, {
      type: "tunnel-rejected",
      code: "TOO_MANY_TUNNELS",
      message: `This token is limited to ${token.maxConcurrentTunnels} concurrent tunnel(s).`,
    });
    ws.close(1008, "too many tunnels");
    return undefined;
  }

  const decision = decideDomain(ctx.db, ctx.config, message.tunnelName, message.requestedDomain, token);
  if (!decision.ok) {
    send(ws, { type: "tunnel-rejected", code: decision.code, message: decision.message });
    ws.close(1008, "domain rejected");
    return undefined;
  }

  if (
    !ctx.registry.canClaimName(message.tunnelName, token.id) ||
    !ctx.registry.canClaimDomain(decision.hostname, token.id)
  ) {
    send(ws, {
      type: "tunnel-rejected",
      code: "DOMAIN_ALREADY_CLAIMED",
      message: "This tunnel name or domain is currently in use by another connection.",
    });
    ws.close(1008, "already claimed");
    return undefined;
  }

  const tunnelId = crypto.randomUUID();
  const tunnel = ctx.registry.register({
    tunnelId,
    tunnelName: message.tunnelName,
    assignedDomain: decision.hostname,
    tokenId: token.id,
    socket: ws,
    accessPassword: message.accessPassword,
  });

  recordAuditEvent(ctx.db, "tunnel-registered", {
    tunnelId,
    tunnelName: message.tunnelName,
    assignedDomain: decision.hostname,
    tokenId: token.id,
  });

  logger.info("tunnel registered", {
    tunnelId,
    tunnelName: message.tunnelName,
    assignedDomain: decision.hostname,
  });

  send(ws, {
    type: "tunnel-registered",
    tunnelId,
    tunnelName: message.tunnelName,
    publicUrl: `https://${decision.hostname}`,
    assignedDomain: decision.hostname,
  });

  return tunnel;
}

function dispatchAgentMessage(
  tunnel: ActiveTunnel,
  message: AgentToRelayMessage,
  ctx: ConnectionContext
): void {
  switch (message.type) {
    case "response-start":
      onResponseStart(tunnel, message.requestId, message.status, message.headers);
      break;
    case "response-data":
      onResponseData(tunnel, message.requestId, message.data, ctx.metrics);
      break;
    case "response-end":
      onResponseEnd(tunnel, message.requestId, ctx.metrics);
      break;
    case "websocket-data":
      onAgentWebSocketData(tunnel, message.socketId, message.data, message.isBinary, ctx.metrics);
      break;
    case "websocket-close":
      onAgentWebSocketClose(tunnel, message.socketId, message.code, message.reason, ctx.metrics);
      break;
    case "websocket-accepted":
      break;
    case "error":
      if (message.requestId) onAgentRequestError(tunnel, message, ctx.metrics);
      else if (message.socketId) {
        onAgentWebSocketClose(tunnel, message.socketId, 1011, message.message, ctx.metrics);
      }
      break;
    case "pong":
      break;
    case "ping":
      send(tunnel.socket, { type: "pong", timestamp: message.timestamp });
      break;
    default:
      logger.warn("unexpected message from agent", { type: (message as { type: string }).type });
  }
}

function send(ws: WebSocket, message: unknown): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

main();
