import http from "node:http";
import https from "node:https";
import { WebSocket as TargetWebSocket, type RawData } from "ws";
import {
  isSendableCloseCode,
  type AgentToRelayMessage,
  type HeaderMap,
  type RequestDataMessage,
  type RequestEndMessage,
  type RequestStartMessage,
  type WebSocketCloseMessage,
  type WebSocketDataMessage,
  type WebSocketOpenMessage,
} from "@simple-tunnel/protocol";
import type { Logger } from "./logger.js";

export type SendFn = (message: AgentToRelayMessage) => void;

// Shared with client.ts: the relay wraps forwarded WS frames as base64 text inside a
// JSON envelope, so both the relay link and the local target link need headroom above
// the relay's public-facing per-frame limit (default 1 MiB raw), not an equal value.
export const CONTROL_CHANNEL_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

function toHeaderMap(headers: http.IncomingHttpHeaders): HeaderMap {
  const result: HeaderMap = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    result[key] = value;
  }
  return result;
}

export function createLocalProxy(targetBase: string, sendFn: SendFn, logger: Logger) {
  const targetUrl = new URL(targetBase);
  const isHttps = targetUrl.protocol === "https:";
  const httpModule = isHttps ? https : http;
  const targetPort = targetUrl.port ? Number.parseInt(targetUrl.port, 10) : isHttps ? 443 : 80;

  const inFlightRequests = new Map<string, http.ClientRequest>();
  const targetSockets = new Map<string, TargetWebSocket>();

  function handleRequestStart(msg: RequestStartMessage): void {
    const headers: http.OutgoingHttpHeaders = { ...msg.headers, host: targetUrl.host };

    const req = httpModule.request(
      {
        hostname: targetUrl.hostname,
        port: targetPort,
        method: msg.method,
        path: msg.path,
        headers,
        rejectUnauthorized: isHttps ? true : undefined,
      },
      (res) => {
        sendFn({
          type: "response-start",
          requestId: msg.requestId,
          status: res.statusCode ?? 502,
          headers: toHeaderMap(res.headers),
        });

        res.on("data", (chunk: Buffer) => {
          sendFn({ type: "response-data", requestId: msg.requestId, data: chunk.toString("base64") });
        });

        res.on("end", () => {
          sendFn({ type: "response-end", requestId: msg.requestId });
          inFlightRequests.delete(msg.requestId);
        });

        res.on("error", (err) => {
          sendFn({
            type: "error",
            requestId: msg.requestId,
            code: "LOCAL_TARGET_UNAVAILABLE",
            message: String(err),
          });
          inFlightRequests.delete(msg.requestId);
        });
      }
    );

    req.on("error", (err) => {
      logger.warn(`local target unreachable for ${msg.method} ${msg.path}: ${err.message}`);
      sendFn({
        type: "error",
        requestId: msg.requestId,
        code: "LOCAL_TARGET_UNAVAILABLE",
        message: err.message,
      });
      inFlightRequests.delete(msg.requestId);
    });

    inFlightRequests.set(msg.requestId, req);
  }

  function handleRequestData(msg: RequestDataMessage): void {
    inFlightRequests.get(msg.requestId)?.write(Buffer.from(msg.data, "base64"));
  }

  function handleRequestEnd(msg: RequestEndMessage): void {
    inFlightRequests.get(msg.requestId)?.end();
  }

  function cancelRequest(requestId: string): void {
    inFlightRequests.get(requestId)?.destroy();
    inFlightRequests.delete(requestId);
  }

  function handleWebSocketOpen(msg: WebSocketOpenMessage): void {
    const wsProtocol = isHttps ? "wss:" : "ws:";
    const url = `${wsProtocol}//${targetUrl.host}${msg.path}`;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(msg.headers)) {
      if (typeof value === "string" && key.toLowerCase() !== "host") headers[key] = value;
    }

    const targetWs = new TargetWebSocket(url, {
      headers,
      rejectUnauthorized: isHttps ? true : undefined,
      maxPayload: CONTROL_CHANNEL_MAX_PAYLOAD_BYTES,
    });
    targetSockets.set(msg.socketId, targetWs);

    targetWs.on("open", () => {
      sendFn({ type: "websocket-accepted", socketId: msg.socketId });
    });

    targetWs.on("message", (data: RawData, isBinary: boolean) => {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      sendFn({ type: "websocket-data", socketId: msg.socketId, data: buffer.toString("base64"), isBinary });
    });

    targetWs.on("close", (code: number, reason: Buffer) => {
      sendFn({ type: "websocket-close", socketId: msg.socketId, code, reason: reason.toString() });
      targetSockets.delete(msg.socketId);
    });

    targetWs.on("error", (err) => {
      logger.warn(`local websocket target unreachable for ${msg.path}: ${err.message}`);
      sendFn({
        type: "error",
        socketId: msg.socketId,
        code: "LOCAL_TARGET_UNAVAILABLE",
        message: err.message,
      });
      targetSockets.delete(msg.socketId);
    });
  }

  function handleWebSocketData(msg: WebSocketDataMessage): void {
    const targetWs = targetSockets.get(msg.socketId);
    if (!targetWs || targetWs.readyState !== targetWs.OPEN) return;
    targetWs.send(Buffer.from(msg.data, "base64"), { binary: msg.isBinary });
  }

  function handleWebSocketClose(msg: WebSocketCloseMessage): void {
    const targetWs = targetSockets.get(msg.socketId);
    if (!targetWs) return;
    if (isSendableCloseCode(msg.code)) {
      targetWs.close(msg.code, msg.reason);
    } else {
      targetWs.close();
    }
    targetSockets.delete(msg.socketId);
  }

  function closeAll(): void {
    for (const req of inFlightRequests.values()) req.destroy();
    inFlightRequests.clear();
    for (const ws of targetSockets.values()) ws.close();
    targetSockets.clear();
  }

  return {
    handleRequestStart,
    handleRequestData,
    handleRequestEnd,
    cancelRequest,
    handleWebSocketOpen,
    handleWebSocketData,
    handleWebSocketClose,
    closeAll,
  };
}
