import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

export type TokenRow = {
  id: string;
  token_hash: string;
  enabled: number;
  allowed_domain_patterns: string;
  max_concurrent_tunnels: number;
  expires_at: string | null;
  created_at: string;
  label: string | null;
};

export type DomainRow = {
  hostname: string;
  token_id: string;
  reserved_at: string;
};

export type DomainVerificationRow = {
  hostname: string;
  token_id: string;
  method: "dns-txt" | "http";
  verification_value: string;
  verified: number;
  created_at: string;
  verified_at: string | null;
};

export function openDatabase(dbPath: string): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS tokens (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      allowed_domain_patterns TEXT NOT NULL,
      max_concurrent_tunnels INTEGER NOT NULL DEFAULT 10,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      label TEXT
    );

    CREATE TABLE IF NOT EXISTS domains (
      hostname TEXT PRIMARY KEY,
      token_id TEXT NOT NULL,
      reserved_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS domain_verifications (
      hostname TEXT PRIMARY KEY,
      token_id TEXT NOT NULL,
      method TEXT NOT NULL,
      verification_value TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      verified_at TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      event TEXT NOT NULL,
      details TEXT
    );
  `);
  return db;
}

export function recordAuditEvent(
  db: Database.Database,
  event: string,
  details?: Record<string, unknown>
): void {
  db.prepare(`INSERT INTO audit_events (ts, event, details) VALUES (?, ?, ?)`).run(
    new Date().toISOString(),
    event,
    details ? JSON.stringify(details) : null
  );
}
