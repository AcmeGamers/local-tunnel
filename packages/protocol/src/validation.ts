import { PROTOCOL_VERSION, type ProtocolMessage } from "./messages.js";

const TUNNEL_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const HOSTNAME_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeDomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, "");
}

export function isSyntacticallyValidHostname(hostname: string): boolean {
  if (!hostname || hostname.length > 253) return false;
  if (hostname.includes("://") || hostname.includes("/") || hostname.includes(":")) {
    return false;
  }
  const labels = hostname.split(".");
  if (labels.length < 2) return false;
  return labels.every((label) => HOSTNAME_LABEL_PATTERN.test(label));
}

export function isAllowedDomain(hostname: string, rootDomain: string): boolean {
  return hostname !== rootDomain && hostname.endsWith(`.${rootDomain}`);
}

export function isValidTunnelName(name: string): boolean {
  return TUNNEL_NAME_PATTERN.test(name) && name.length <= 63;
}

/**
 * Matches a hostname against a glob-style domain pattern where "*" matches
 * exactly one hostname label (e.g. "*.tunnel.example.com" matches
 * "jam.tunnel.example.com" but not "a.b.tunnel.example.com").
 */
export function matchesDomainPattern(hostname: string, pattern: string): boolean {
  if (pattern === hostname) return true;
  if (!pattern.includes("*")) return false;
  const patternLabels = pattern.split(".");
  const hostLabels = hostname.split(".");
  if (patternLabels.length !== hostLabels.length) return false;
  return patternLabels.every((label, i) => label === "*" || label === hostLabels[i]);
}

export function isProtocolMessage(value: unknown): value is ProtocolMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

export function isSupportedProtocolVersion(version: unknown): boolean {
  return version === PROTOCOL_VERSION;
}

const RESERVED_CLOSE_CODES = new Set([1004, 1005, 1006, 1015]);

/**
 * WebSocket close codes 1004-1006 and 1015 are reserved for receive-side use
 * only; sending them on the wire is a protocol violation that some WebSocket
 * implementations (e.g. ws) throw on. Use this to guard forwarded close codes.
 */
export function isSendableCloseCode(code: number | undefined): code is number {
  return typeof code === "number" && code >= 1000 && code <= 4999 && !RESERVED_CLOSE_CODES.has(code);
}

export function parseProtocolMessage(raw: string): ProtocolMessage | null {
  try {
    const parsed = JSON.parse(raw);
    return isProtocolMessage(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
