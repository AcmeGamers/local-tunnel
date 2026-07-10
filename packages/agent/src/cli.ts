#!/usr/bin/env node
import fs from "node:fs";
import { resolveOptionsFromEnv, validateOptions, type AgentOptions, type LogLevel } from "./config.js";
import { startAgent } from "./client.js";

type CliFlags = Partial<AgentOptions> & { config?: string };

const KNOWN_SUBCOMMANDS = new Set(["expose"]);
const BOOLEAN_FLAGS = new Set(["insecure", "allow-lan"]);

function printHelp(): void {
  console.log(`Simple Tunnel — expose a local application through a relay.

Usage:
  simple-tunnel expose --server <wss://...> --token <token> --name <name> --target <http://...> [options]

Options:
  --server <url>            Relay agent endpoint, e.g. wss://agent.tunnel.example.com
  --token <token>           Authentication token
  --name <name>             Tunnel name (used for the automatic subdomain)
  --target <url>            Local application to expose, e.g. http://127.0.0.1:3000
  --domain <hostname>       Request a specific personalized domain instead of the automatic one
  --password <value>        Require HTTP Basic Auth with this password on the public tunnel
  --insecure                Skip TLS certificate verification when connecting to the relay
  --allow-lan               Allow --target to point at a non-loopback address
  --log-level <level>       debug | info | warn | error (default: info)
  --reconnect-delay <ms>    Use a fixed reconnect delay instead of exponential backoff
  --config <path>           Load options from a JSON file (CLI flags take precedence)

Environment variables (used when the matching flag is omitted):
  SIMPLE_TUNNEL_SERVER, SIMPLE_TUNNEL_TOKEN, SIMPLE_TUNNEL_NAME, SIMPLE_TUNNEL_TARGET,
  SIMPLE_TUNNEL_DOMAIN, SIMPLE_TUNNEL_PASSWORD`);
}

function parseArgs(argv: string[]): CliFlags {
  const flags: CliFlags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg?.startsWith("--")) continue;
    const key = arg.slice(2);
    const takesValue = !BOOLEAN_FLAGS.has(key);
    const value = takesValue ? argv[i + 1] : undefined;
    if (takesValue) i += 1;

    switch (key) {
      case "server":
        flags.server = value;
        break;
      case "token":
        flags.token = value;
        break;
      case "name":
        flags.name = value;
        break;
      case "target":
        flags.target = value;
        break;
      case "domain":
        flags.domain = value;
        break;
      case "password":
        flags.password = value;
        break;
      case "insecure":
        flags.insecure = true;
        break;
      case "allow-lan":
        flags.allowLan = true;
        break;
      case "log-level":
        flags.logLevel = value as LogLevel;
        break;
      case "reconnect-delay":
        flags.reconnectDelayMs = value ? Number.parseInt(value, 10) : undefined;
        break;
      case "config":
        flags.config = value;
        break;
      default:
        console.warn(`Unknown flag: --${key}`);
    }
  }
  return flags;
}

function loadConfigFile(path: string | undefined): Partial<AgentOptions> {
  if (!path) return {};
  const raw = fs.readFileSync(path, "utf8");
  return JSON.parse(raw) as Partial<AgentOptions>;
}

function runExpose(argv: string[]): void {
  const cli = parseArgs(argv);
  const fileOptions = loadConfigFile(cli.config);
  const envOptions = resolveOptionsFromEnv();

  const merged: Partial<AgentOptions> = {
    ...envOptions,
    ...fileOptions,
    ...cli,
  };

  try {
    const options = validateOptions(merged);
    startAgent(options);
  } catch (err) {
    console.error((err as Error).message);
    process.exitCode = 1;
  }
}

function main(): void {
  const argv = process.argv.slice(2);
  const first = argv[0];

  if (first === "--help" || first === "-h") {
    printHelp();
    return;
  }

  if (first === "--version") {
    console.log(process.env.npm_package_version ?? "0.1.0");
    return;
  }

  // `simple-tunnel expose ...` is the documented form; a bare flag list (or no
  // args) is treated as an implicit `expose` for backwards compatibility.
  if (first && KNOWN_SUBCOMMANDS.has(first)) {
    runExpose(argv.slice(1));
    return;
  }

  if (first && !first.startsWith("--")) {
    console.error(`Unknown command: ${first}\n`);
    printHelp();
    process.exitCode = 1;
    return;
  }

  runExpose(argv);
}

main();
