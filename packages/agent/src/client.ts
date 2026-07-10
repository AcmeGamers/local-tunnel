import WebSocket from "ws";
import {
  PROTOCOL_VERSION,
  parseProtocolMessage,
  type RelayToAgentMessage,
} from "@simple-tunnel/protocol";
import type { AgentOptions } from "./config.js";
import { createLogger } from "./logger.js";
import { CONTROL_CHANNEL_MAX_PAYLOAD_BYTES, createLocalProxy } from "./local-proxy.js";
import { ReconnectBackoff } from "./reconnect.js";

function buildConnectUrl(server: string): string {
  const url = new URL(server);
  if (!url.pathname || url.pathname === "/") url.pathname = "/connect";
  return url.toString();
}

export function startAgent(options: AgentOptions): void {
  const logger = createLogger(options.logLevel);
  const backoff = new ReconnectBackoff(options.reconnectDelayMs);
  const connectUrl = buildConnectUrl(options.server);
  let stopped = false;
  let currentSocket: WebSocket | undefined;

  logger.info("Simple Tunnel\n");
  logger.info(`Relay:   ${options.server}`);
  logger.info(`Local:   ${options.target}`);
  logger.info(`Tunnel:  ${options.name}`);

  connect();

  process.on("SIGINT", () => stop());
  process.on("SIGTERM", () => stop());

  function stop(): void {
    stopped = true;
    currentSocket?.close(1000, "client shutdown");
    process.exit(0);
  }

  function connect(): void {
    if (stopped) return;

    const ws = new WebSocket(connectUrl, {
      rejectUnauthorized: options.insecure ? false : true,
      maxPayload: CONTROL_CHANNEL_MAX_PAYLOAD_BYTES,
    });
    currentSocket = ws;

    const proxy = createLocalProxy(options.target, (message) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
    }, logger);

    let heartbeatInterval: NodeJS.Timeout | undefined;

    ws.on("open", () => {
      logger.debug("connected to relay, registering tunnel");
      ws.send(
        JSON.stringify({
          type: "register-tunnel",
          protocolVersion: PROTOCOL_VERSION,
          token: options.token,
          tunnelName: options.name,
          requestedDomain: options.domain,
          targetDescription: options.target,
          accessPassword: options.password,
        })
      );
    });

    ws.on("message", (raw) => {
      const message = parseProtocolMessage(raw.toString()) as RelayToAgentMessage | null;
      if (!message) {
        logger.warn("received malformed message from relay");
        return;
      }
      handleMessage(message);
    });

    ws.on("close", (code, reasonBuf) => {
      if (heartbeatInterval) clearInterval(heartbeatInterval);
      proxy.closeAll();
      if (stopped) return;

      if (code === 1008) {
        // Rejected by the relay for auth/domain reasons — not retryable without a config change.
        logger.error(`Connection closed by relay: ${reasonBuf.toString() || "rejected"}`);
        process.exitCode = 1;
        return;
      }

      const delay = backoff.next();
      logger.warn(`Disconnected from relay (code ${code}). Reconnecting in ${Math.round(delay / 1000)}s...`);
      setTimeout(connect, delay);
    });

    ws.on("error", (err) => {
      logger.error(`Relay connection error: ${err.message}`);
    });

    function handleMessage(message: RelayToAgentMessage): void {
      switch (message.type) {
        case "tunnel-registered":
          backoff.reset();
          logger.info(`Public:  ${message.publicUrl}`);
          if (options.password) logger.info(`Access:  password-protected`);
          logger.info(`Status:  Connected\n`);
          heartbeatInterval = setInterval(() => {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
            }
          }, 15_000);
          break;
        case "tunnel-rejected":
          logger.error(`Tunnel rejected [${message.code}]: ${message.message}`);
          break;
        case "request-start":
          proxy.handleRequestStart(message);
          break;
        case "request-data":
          proxy.handleRequestData(message);
          break;
        case "request-end":
          proxy.handleRequestEnd(message);
          break;
        case "cancel-request":
          proxy.cancelRequest(message.requestId);
          break;
        case "websocket-open":
          proxy.handleWebSocketOpen(message);
          break;
        case "websocket-data":
          proxy.handleWebSocketData(message);
          break;
        case "websocket-close":
          proxy.handleWebSocketClose(message);
          break;
        case "ping":
          ws.send(JSON.stringify({ type: "pong", timestamp: message.timestamp }));
          break;
        case "pong":
          break;
        case "error":
          logger.warn(`Relay error [${message.code}]: ${message.message}`);
          break;
        default:
          logger.warn(`Unhandled message type: ${(message as { type: string }).type}`);
      }
    }
  }
}
