import { loadConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { createToken, deleteToken, listTokens, setTokenEnabled } from "./authentication.js";

function parseArgs(argv: string[]): { command: string; flags: Record<string, string> } {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg?.startsWith("--")) {
      const key = arg.slice(2);
      const value = rest[i + 1];
      if (value !== undefined && !value.startsWith("--")) {
        flags[key] = value;
        i += 1;
      } else {
        flags[key] = "true";
      }
    }
  }
  return { command: command ?? "help", flags };
}

function printHelp(): void {
  console.log(`Usage:
  simple-tunnel-token create --pattern "*.tunnel.example.com[,other.pattern]" [--max 10] [--label name] [--expires 2026-12-31]
  simple-tunnel-token list
  simple-tunnel-token enable <id>
  simple-tunnel-token disable <id>
  simple-tunnel-token delete <id>`);
}

function main(): void {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const { command, flags } = parseArgs(process.argv.slice(2));

  switch (command) {
    case "create": {
      const pattern = flags.pattern;
      if (!pattern) {
        console.error("--pattern is required, e.g. --pattern \"*.tunnel.example.com\"");
        process.exitCode = 1;
        return;
      }
      const created = createToken(db, {
        allowedDomainPatterns: pattern.split(",").map((p) => p.trim()),
        maxConcurrentTunnels: flags.max ? Number.parseInt(flags.max, 10) : undefined,
        expiresAt: flags.expires ? new Date(flags.expires) : undefined,
        label: flags.label,
      });
      console.log(`Token created.\n  id:    ${created.id}\n  token: ${created.plaintext}\n\nStore this token securely; it will not be shown again.`);
      break;
    }
    case "list": {
      const tokens = listTokens(db);
      console.table(
        tokens.map((t) => ({
          id: t.id,
          label: t.label ?? "",
          enabled: t.enabled,
          maxConcurrentTunnels: t.maxConcurrentTunnels,
          allowedDomainPatterns: t.allowedDomainPatterns.join(", "),
          expiresAt: t.expiresAt?.toISOString() ?? "",
        }))
      );
      break;
    }
    case "enable":
    case "disable": {
      const id = process.argv[3];
      if (!id) {
        console.error("Usage: simple-tunnel-token enable|disable <id>");
        process.exitCode = 1;
        return;
      }
      const ok = setTokenEnabled(db, id, command === "enable");
      console.log(ok ? "Updated." : "Token not found.");
      break;
    }
    case "delete": {
      const id = process.argv[3];
      if (!id) {
        console.error("Usage: simple-tunnel-token delete <id>");
        process.exitCode = 1;
        return;
      }
      const ok = deleteToken(db, id);
      console.log(ok ? "Deleted." : "Token not found.");
      break;
    }
    default:
      printHelp();
  }

  db.close();
}

main();
