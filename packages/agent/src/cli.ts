import fs from "node:fs";
import { resolveOptionsFromEnv, validateOptions, type AgentOptions, type LogLevel } from "./config.js";
import { startAgent } from "./client.js";

type CliFlags = Partial<AgentOptions> & { config?: string };

function parseArgs(argv: string[]): CliFlags {
  const flags: CliFlags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg?.startsWith("--")) continue;
    const key = arg.slice(2);
    const takesValue = !["insecure", "allow-lan"].includes(key);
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

function main(): void {
  const cli = parseArgs(process.argv.slice(2));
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

main();
