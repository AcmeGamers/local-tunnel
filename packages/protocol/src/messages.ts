export const PROTOCOL_VERSION = 1 as const;

export type HeaderMap = Record<string, string | string[]>;

export type RegisterTunnelMessage = {
  type: "register-tunnel";
  protocolVersion: typeof PROTOCOL_VERSION;
  token: string;
  tunnelName: string;
  requestedDomain?: string;
  targetDescription?: string;
  accessPassword?: string;
};

export type TunnelRegisteredMessage = {
  type: "tunnel-registered";
  tunnelId: string;
  tunnelName: string;
  publicUrl: string;
  assignedDomain: string;
};

export type TunnelRejectionCode =
  | "INVALID_TOKEN"
  | "TOKEN_EXPIRED"
  | "TOKEN_DISABLED"
  | "TOO_MANY_TUNNELS"
  | "PROTOCOL_VERSION_MISMATCH"
  | "DOMAIN_NOT_ALLOWED"
  | "DOMAIN_ALREADY_CLAIMED"
  | "INVALID_DOMAIN"
  | "RESERVED_DOMAIN"
  | "INVALID_TUNNEL_NAME"
  | "RATE_LIMITED";

export type TunnelRejectedMessage = {
  type: "tunnel-rejected";
  code: TunnelRejectionCode;
  message: string;
};

export type RequestStartMessage = {
  type: "request-start";
  requestId: string;
  method: string;
  path: string;
  headers: HeaderMap;
};

export type RequestDataMessage = {
  type: "request-data";
  requestId: string;
  data: string; // base64
};

export type RequestEndMessage = {
  type: "request-end";
  requestId: string;
};

export type ResponseStartMessage = {
  type: "response-start";
  requestId: string;
  status: number;
  headers: HeaderMap;
};

export type ResponseDataMessage = {
  type: "response-data";
  requestId: string;
  data: string; // base64
};

export type ResponseEndMessage = {
  type: "response-end";
  requestId: string;
};

export type WebSocketOpenMessage = {
  type: "websocket-open";
  socketId: string;
  path: string;
  headers: HeaderMap;
};

export type WebSocketAcceptedMessage = {
  type: "websocket-accepted";
  socketId: string;
};

export type WebSocketDataMessage = {
  type: "websocket-data";
  socketId: string;
  data: string; // base64
  isBinary: boolean;
};

export type WebSocketCloseMessage = {
  type: "websocket-close";
  socketId: string;
  code?: number;
  reason?: string;
};

export type CancelRequestMessage = {
  type: "cancel-request";
  requestId: string;
};

export type PingMessage = {
  type: "ping";
  timestamp: number;
};

export type PongMessage = {
  type: "pong";
  timestamp: number;
};

export type ErrorCode =
  | "TUNNEL_OFFLINE"
  | "LOCAL_TARGET_UNAVAILABLE"
  | "INTERNAL_ERROR"
  | "REQUEST_TIMEOUT";

export type ErrorMessage = {
  type: "error";
  requestId?: string;
  socketId?: string;
  code: ErrorCode;
  message: string;
};

export type AgentToRelayMessage =
  | RegisterTunnelMessage
  | ResponseStartMessage
  | ResponseDataMessage
  | ResponseEndMessage
  | WebSocketAcceptedMessage
  | WebSocketDataMessage
  | WebSocketCloseMessage
  | ErrorMessage
  | PingMessage
  | PongMessage;

export type RelayToAgentMessage =
  | TunnelRegisteredMessage
  | TunnelRejectedMessage
  | RequestStartMessage
  | RequestDataMessage
  | RequestEndMessage
  | WebSocketOpenMessage
  | WebSocketDataMessage
  | WebSocketCloseMessage
  | CancelRequestMessage
  | ErrorMessage
  | PingMessage
  | PongMessage;

export type ProtocolMessage = AgentToRelayMessage | RelayToAgentMessage;
