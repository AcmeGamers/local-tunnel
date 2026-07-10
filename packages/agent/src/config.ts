export type LogLevel = "debug" | "info" | "warn" | "error";

export type AgentOptions = {
  server: string;
  token: string;
  name: string;
  target: string;
  domain?: string;
  password?: string;
  insecure: boolean;
  allowLan: boolean;
  reconnectDelayMs?: number;
  logLevel: LogLevel;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackTarget(target: string): boolean {
  try {
    const url = new URL(target);
    return LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export function resolveOptionsFromEnv(): Partial<AgentOptions> {
  return {
    server: process.env.SIMPLE_TUNNEL_SERVER,
    token: process.env.SIMPLE_TUNNEL_TOKEN,
    name: process.env.SIMPLE_TUNNEL_NAME,
    target: process.env.SIMPLE_TUNNEL_TARGET,
    domain: process.env.SIMPLE_TUNNEL_DOMAIN,
    password: process.env.SIMPLE_TUNNEL_PASSWORD,
  };
}

export function validateOptions(options: Partial<AgentOptions>): AgentOptions {
  const missing = (["server", "token", "name", "target"] as const).filter((key) => !options[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required option(s): ${missing.map((k) => `--${k}`).join(", ")}`);
  }

  const target = options.target!;
  if (!options.allowLan && !isLoopbackTarget(target)) {
    throw new Error(
      `Target "${target}" is not a loopback address. Pass --allow-lan to expose non-loopback targets.`
    );
  }

  return {
    server: options.server!,
    token: options.token!,
    name: options.name!,
    target,
    domain: options.domain,
    password: options.password,
    insecure: options.insecure ?? false,
    allowLan: options.allowLan ?? false,
    reconnectDelayMs: options.reconnectDelayMs,
    logLevel: options.logLevel ?? "info",
  };
}
