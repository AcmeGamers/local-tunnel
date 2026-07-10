import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData } from "ws";
import { isSendableCloseCode, type HeaderMap, type RelayToAgentMessage } from "@simple-tunnel/protocol";
import type { RelayConfig } from "./config.js";
import type { TunnelRegistry, ActiveTunnel } from "./tunnel-registry.js";
import type { Metrics } from "./metrics.js";
import { isAuthorizedForTunnel } from "./access-control.js";
import { normalizeHostHeader } from "./http-proxy.js";
import { logger } from "./logger.js";

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  404: "Not Found",
  429: "Too Many Requests",
  503: "Service Unavailable",
};

function sendToAgent(tunnel: ActiveTunnel, message: RelayToAgentMessage): void {
  if (tunnel.socket.readyState === tunnel.socket.OPEN) {
    tunnel.socket.send(JSON.stringify(message));
  }
}

function rejectUpgrade(
  socket: Duplex,
  status: number,
  message: string,
  extraHeaders: Record<string, string> = {}
): void {
  const body = JSON.stringify({ error: "NOT_FOUND", message });
  const headerLines = Object.entries(extraHeaders)
    .map(([key, value]) => `${key}: ${value}\r\n`)
    .join("");
  socket.write(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? "Error"}\r\n` +
      `Content-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      headerLines +
      `Connection: close\r\n\r\n${body}`
  );
  socket.destroy();
}

function buildForwardHeaders(req: IncomingMessage, hostname: string): HeaderMap {
  const headers: HeaderMap = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers[key] = value;
  }
  headers["x-forwarded-host"] = hostname;
  headers["x-forwarded-proto"] = "https";
  return headers;
}

export function createPublicWebSocketServer(maxPayloadBytes: number): WebSocketServer {
  return new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes });
}

export function handlePublicUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  wss: WebSocketServer,
  registry: TunnelRegistry,
  metrics: Metrics,
  config: RelayConfig
): void {
  const hostname = normalizeHostHeader(req.headers.host);
  if (!hostname) {
    rejectUpgrade(socket, 400, "Missing Host header.");
    return;
  }

  const tunnel = registry.getByDomain(hostname);
  if (!tunnel || tunnel.status !== "connected") {
    rejectUpgrade(socket, 503, "The requested tunnel is not currently connected.");
    return;
  }

  if (!isAuthorizedForTunnel(tunnel, req.headers.authorization)) {
    rejectUpgrade(socket, 401, "This tunnel is password-protected.", {
      "WWW-Authenticate": `Basic realm="${hostname}"`,
    });
    return;
  }

  if (metrics.activeWebsockets >= config.maxGlobalConcurrentConnections) {
    rejectUpgrade(socket, 503, "The relay is at capacity. Try again shortly.");
    return;
  }

  if (tunnel.pendingSockets.size >= config.maxConcurrentWebsocketsPerTunnel) {
    rejectUpgrade(socket, 429, "This tunnel has too many concurrent WebSocket connections.");
    return;
  }

  wss.handleUpgrade(req, socket, head, (publicWs) => {
    const socketId = crypto.randomUUID();
    tunnel.pendingSockets.set(socketId, { ws: publicWs });
    metrics.activeWebsockets += 1;

    sendToAgent(tunnel, {
      type: "websocket-open",
      socketId,
      path: req.url ?? "/",
      headers: buildForwardHeaders(req, hostname),
    });

    publicWs.on("message", (data: RawData, isBinary: boolean) => {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      metrics.bytesUploaded += buffer.length;
      sendToAgent(tunnel, {
        type: "websocket-data",
        socketId,
        data: buffer.toString("base64"),
        isBinary,
      });
    });

    publicWs.on("close", (code: number, reasonBuf: Buffer) => {
      metrics.activeWebsockets -= 1;
      if (tunnel.pendingSockets.delete(socketId)) {
        sendToAgent(tunnel, {
          type: "websocket-close",
          socketId,
          code,
          reason: reasonBuf.toString(),
        });
      }
    });

    publicWs.on("error", (err) => {
      logger.warn("public websocket error", { socketId, error: String(err) });
    });
  });
}

export function onAgentWebSocketData(
  tunnel: ActiveTunnel,
  socketId: string,
  data: string,
  isBinary: boolean,
  metrics: Metrics
): void {
  const pending = tunnel.pendingSockets.get(socketId);
  if (!pending) return;
  const buffer = Buffer.from(data, "base64");
  metrics.bytesDownloaded += buffer.length;
  pending.ws.send(buffer, { binary: isBinary });
}

export function onAgentWebSocketClose(
  tunnel: ActiveTunnel,
  socketId: string,
  code: number | undefined,
  reason: string | undefined,
  metrics: Metrics
): void {
  const pending = tunnel.pendingSockets.get(socketId);
  if (!pending) return;
  metrics.activeWebsockets -= 1;
  tunnel.pendingSockets.delete(socketId);
  pending.ws.close(isSendableCloseCode(code) ? code : 1011, reason);
}

