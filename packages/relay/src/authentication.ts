import crypto from "node:crypto";
import type Database from "better-sqlite3";
import type { TokenRow } from "./db.js";
import { recordAuditEvent } from "./db.js";

export type AuthorizedToken = {
  id: string;
  enabled: boolean;
  allowedDomainPatterns: string[];
  maxConcurrentTunnels: number;
  expiresAt: Date | null;
  label: string | null;
};

export function hashToken(plaintext: string): string {
  return crypto.createHash("sha256").update(plaintext, "utf8").digest("hex");
}

export function generateTokenPlaintext(): string {
  return crypto.randomBytes(32).toString("hex");
}

function rowToToken(row: TokenRow): AuthorizedToken {
  return {
    id: row.id,
    enabled: row.enabled === 1,
    allowedDomainPatterns: JSON.parse(row.allowed_domain_patterns),
    maxConcurrentTunnels: row.max_concurrent_tunnels,
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
    label: row.label,
  };
}

export function createToken(
  db: Database.Database,
  options: {
    allowedDomainPatterns: string[];
    maxConcurrentTunnels?: number;
    expiresAt?: Date;
    label?: string;
  }
): { id: string; plaintext: string; token: AuthorizedToken } {
  const id = crypto.randomUUID();
  const plaintext = generateTokenPlaintext();
  const createdAt = new Date().toISOString();
  const maxConcurrentTunnels = options.maxConcurrentTunnels ?? 10;

  db.prepare(
    `INSERT INTO tokens (id, token_hash, enabled, allowed_domain_patterns, max_concurrent_tunnels, expires_at, created_at, label)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
  ).run(
    id,
    hashToken(plaintext),
    JSON.stringify(options.allowedDomainPatterns),
    maxConcurrentTunnels,
    options.expiresAt ? options.expiresAt.toISOString() : null,
    createdAt,
    options.label ?? null
  );

  recordAuditEvent(db, "token-created", { tokenId: id, label: options.label });

  return {
    id,
    plaintext,
    token: {
      id,
      enabled: true,
      allowedDomainPatterns: options.allowedDomainPatterns,
      maxConcurrentTunnels,
      expiresAt: options.expiresAt ?? null,
      label: options.label ?? null,
    },
  };
}

/**
 * Ensures a token with a caller-chosen plaintext value exists in the database, so an
 * operator can set a stable token via an env var (e.g. BOOTSTRAP_TOKEN) instead of
 * capturing a randomly generated one from CLI output. Idempotent across restarts: if a
 * token with this plaintext's hash already exists, its permissions are kept in sync
 * with the current options instead of creating a duplicate.
 */
export function ensureBootstrapToken(
  db: Database.Database,
  plaintext: string,
  options: {
    allowedDomainPatterns: string[];
    maxConcurrentTunnels?: number;
    label?: string;
  }
): { id: string; created: boolean } {
  const tokenHash = hashToken(plaintext);
  const maxConcurrentTunnels = options.maxConcurrentTunnels ?? 10;
  const existing = db.prepare(`SELECT id FROM tokens WHERE token_hash = ?`).get(tokenHash) as
    | { id: string }
    | undefined;

  if (existing) {
    db.prepare(
      `UPDATE tokens SET enabled = 1, allowed_domain_patterns = ?, max_concurrent_tunnels = ?, label = ?
       WHERE id = ?`
    ).run(
      JSON.stringify(options.allowedDomainPatterns),
      maxConcurrentTunnels,
      options.label ?? null,
      existing.id
    );
    return { id: existing.id, created: false };
  }

  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO tokens (id, token_hash, enabled, allowed_domain_patterns, max_concurrent_tunnels, expires_at, created_at, label)
     VALUES (?, ?, 1, ?, ?, NULL, ?, ?)`
  ).run(
    id,
    tokenHash,
    JSON.stringify(options.allowedDomainPatterns),
    maxConcurrentTunnels,
    new Date().toISOString(),
    options.label ?? null
  );
  recordAuditEvent(db, "token-bootstrapped", { tokenId: id, label: options.label });
  return { id, created: true };
}

export function findTokenByPlaintext(
  db: Database.Database,
  plaintext: string
): AuthorizedToken | null {
  const row = db
    .prepare(`SELECT * FROM tokens WHERE token_hash = ?`)
    .get(hashToken(plaintext)) as TokenRow | undefined;
  return row ? rowToToken(row) : null;
}

export function listTokens(db: Database.Database): AuthorizedToken[] {
  const rows = db.prepare(`SELECT * FROM tokens ORDER BY created_at DESC`).all() as TokenRow[];
  return rows.map(rowToToken);
}

export function setTokenEnabled(db: Database.Database, id: string, enabled: boolean): boolean {
  const result = db.prepare(`UPDATE tokens SET enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, id);
  if (result.changes > 0) {
    recordAuditEvent(db, enabled ? "token-enabled" : "token-disabled", { tokenId: id });
  }
  return result.changes > 0;
}

export function deleteToken(db: Database.Database, id: string): boolean {
  const result = db.prepare(`DELETE FROM tokens WHERE id = ?`).run(id);
  if (result.changes > 0) {
    recordAuditEvent(db, "token-deleted", { tokenId: id });
  }
  return result.changes > 0;
}

export type TokenValidationResult =
  | { ok: true; token: AuthorizedToken }
  | { ok: false; code: "INVALID_TOKEN" | "TOKEN_EXPIRED" | "TOKEN_DISABLED" };

export function validateToken(db: Database.Database, plaintext: string): TokenValidationResult {
  const token = findTokenByPlaintext(db, plaintext);
  if (!token) return { ok: false, code: "INVALID_TOKEN" };
  if (!token.enabled) return { ok: false, code: "TOKEN_DISABLED" };
  if (token.expiresAt && token.expiresAt.getTime() < Date.now()) {
    return { ok: false, code: "TOKEN_EXPIRED" };
  }
  return { ok: true, token };
}
