import crypto from "node:crypto";
import dns from "node:dns/promises";
import type Database from "better-sqlite3";
import { normalizeDomain } from "@simple-tunnel/protocol";
import type { DomainVerificationRow } from "./db.js";
import { recordAuditEvent } from "./db.js";

export type VerificationMethod = "dns-txt" | "http";

export function startVerification(
  db: Database.Database,
  hostname: string,
  tokenId: string,
  method: VerificationMethod
): DomainVerificationRow {
  const normalized = normalizeDomain(hostname);
  const value = `simple-tunnel-verification=${crypto.randomBytes(16).toString("hex")}`;
  const createdAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO domain_verifications (hostname, token_id, method, verification_value, verified, created_at, verified_at)
     VALUES (?, ?, ?, ?, 0, ?, NULL)
     ON CONFLICT(hostname) DO UPDATE SET
       token_id = excluded.token_id,
       method = excluded.method,
       verification_value = excluded.verification_value,
       verified = 0,
       created_at = excluded.created_at,
       verified_at = NULL`
  ).run(normalized, tokenId, method, value, createdAt);

  return db
    .prepare(`SELECT * FROM domain_verifications WHERE hostname = ?`)
    .get(normalized) as DomainVerificationRow;
}

async function checkDnsTxt(hostname: string, expectedValue: string): Promise<boolean> {
  const recordName = `_simple-tunnel.${hostname}`;
  try {
    const records = await dns.resolveTxt(recordName);
    return records.some((chunks) => chunks.join("") === expectedValue);
  } catch {
    return false;
  }
}

async function checkHttp(hostname: string, expectedValue: string): Promise<boolean> {
  try {
    const response = await fetch(`http://${hostname}/.well-known/simple-tunnel-verification`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return false;
    const body = (await response.text()).trim();
    return body === expectedValue;
  } catch {
    return false;
  }
}

export async function checkVerification(
  db: Database.Database,
  hostname: string
): Promise<{ verified: boolean; record?: DomainVerificationRow }> {
  const normalized = normalizeDomain(hostname);
  const record = db
    .prepare(`SELECT * FROM domain_verifications WHERE hostname = ?`)
    .get(normalized) as DomainVerificationRow | undefined;

  if (!record) return { verified: false };

  const verified =
    record.method === "dns-txt"
      ? await checkDnsTxt(normalized, record.verification_value)
      : await checkHttp(normalized, record.verification_value);

  if (verified && record.verified !== 1) {
    db.prepare(
      `UPDATE domain_verifications SET verified = 1, verified_at = ? WHERE hostname = ?`
    ).run(new Date().toISOString(), normalized);
    recordAuditEvent(db, "domain-verified", { hostname: normalized, tokenId: record.token_id });
  }

  const updated = db
    .prepare(`SELECT * FROM domain_verifications WHERE hostname = ?`)
    .get(normalized) as DomainVerificationRow;

  return { verified, record: updated };
}
