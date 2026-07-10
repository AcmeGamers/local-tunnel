import path from "node:path";

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envList(name: string, fallback: string[]): string[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export type RelayConfig = {
  nodeEnv: string;
  host: string;
  publicRelayPort: number;
  agentRelayPort: number;
  adminPort: number;

  tunnelRootDomain: string;
  agentDomain: string;
  reservedSubdomains: string[];

  dbPath: string;

  requestTimeoutMs: number;
  heartbeatIntervalMs: number;
  heartbeatTimeoutMs: number;
  tunnelDisconnectGraceMs: number;

  maxRequestBodyBytes: number;
  maxTunnelsPerToken: number;

  adminToken: string | undefined;
};

export function loadConfig(): RelayConfig {
  const tunnelRootDomain = (process.env.TUNNEL_ROOT_DOMAIN ?? "tunnel.valiosasolutions.com")
    .trim()
    .toLowerCase();

  return {
    nodeEnv: process.env.NODE_ENV ?? "development",
    host: process.env.RELAY_HOST ?? "0.0.0.0",
    publicRelayPort: envInt("PUBLIC_RELAY_PORT", 8080),
    agentRelayPort: envInt("AGENT_RELAY_PORT", 8081),
    adminPort: envInt("ADMIN_PORT", 8082),

    tunnelRootDomain,
    agentDomain: (process.env.AGENT_DOMAIN ?? `agent.${tunnelRootDomain}`).trim().toLowerCase(),
    reservedSubdomains: envList("RESERVED_SUBDOMAINS", ["agent", "api", "admin", "www"]),

    dbPath: process.env.DB_PATH ?? path.resolve(process.cwd(), "data", "simple-tunnel.db"),

    requestTimeoutMs: envInt("REQUEST_TIMEOUT_MS", 120_000),
    heartbeatIntervalMs: envInt("HEARTBEAT_INTERVAL_MS", 15_000),
    heartbeatTimeoutMs: envInt("HEARTBEAT_TIMEOUT_MS", 45_000),
    tunnelDisconnectGraceMs: envInt("TUNNEL_DISCONNECT_GRACE_SECONDS", 30) * 1000,

    maxRequestBodyBytes: envInt("MAX_REQUEST_BODY_BYTES", 104_857_600),
    maxTunnelsPerToken: envInt("MAX_TUNNELS_PER_TOKEN", 10),

    adminToken: process.env.ADMIN_TOKEN,
  };
}
