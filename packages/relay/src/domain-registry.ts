import type Database from "better-sqlite3";
import {
  isAllowedDomain,
  isSyntacticallyValidHostname,
  isValidTunnelName,
  matchesDomainPattern,
  normalizeDomain,
  type TunnelRejectionCode,
} from "@simple-tunnel/protocol";
import type { RelayConfig } from "./config.js";
import type { AuthorizedToken } from "./authentication.js";
import type { DomainRow, DomainVerificationRow } from "./db.js";

export type DomainDecision =
  | { ok: true; hostname: string }
  | { ok: false; code: TunnelRejectionCode; message: string };

function isReservedHostname(hostname: string, config: RelayConfig): boolean {
  if (hostname === config.tunnelRootDomain) return true;
  if (hostname === config.agentDomain) return true;
  return config.reservedSubdomains.some((sub) => hostname === `${sub}.${config.tunnelRootDomain}`);
}

export function resolveRequestedHostname(
  tunnelName: string,
  requestedDomain: string | undefined,
  config: RelayConfig
): string {
  if (requestedDomain) return normalizeDomain(requestedDomain);
  return `${tunnelName}.${config.tunnelRootDomain}`;
}

function getPermanentReservation(db: Database.Database, hostname: string): DomainRow | undefined {
  return db.prepare(`SELECT * FROM domains WHERE hostname = ?`).get(hostname) as
    | DomainRow
    | undefined;
}

export function decideDomain(
  db: Database.Database,
  config: RelayConfig,
  tunnelName: string,
  requestedDomain: string | undefined,
  token: AuthorizedToken
): DomainDecision {
  if (!isValidTunnelName(tunnelName)) {
    return { ok: false, code: "INVALID_TUNNEL_NAME", message: "Tunnel name is invalid." };
  }

  const hostname = resolveRequestedHostname(tunnelName, requestedDomain, config);

  if (!isSyntacticallyValidHostname(hostname)) {
    return { ok: false, code: "INVALID_DOMAIN", message: `"${hostname}" is not a valid hostname.` };
  }

  const isWildcardDomain = isAllowedDomain(hostname, config.tunnelRootDomain);

  if (isWildcardDomain) {
    if (isReservedHostname(hostname, config)) {
      return { ok: false, code: "RESERVED_DOMAIN", message: `"${hostname}" is reserved.` };
    }

    const permitted = token.allowedDomainPatterns.some((pattern) =>
      matchesDomainPattern(hostname, pattern)
    );
    if (!permitted) {
      return {
        ok: false,
        code: "DOMAIN_NOT_ALLOWED",
        message: `Token is not permitted to claim "${hostname}".`,
      };
    }

    const reservation = getPermanentReservation(db, hostname);
    if (reservation && reservation.token_id !== token.id) {
      return {
        ok: false,
        code: "DOMAIN_ALREADY_CLAIMED",
        message: `"${hostname}" is permanently reserved by another token.`,
      };
    }

    return { ok: true, hostname };
  }

  // External custom domain: must be explicitly requested and previously verified.
  if (!requestedDomain) {
    return { ok: false, code: "INVALID_DOMAIN", message: "A custom domain must be requested explicitly." };
  }

  if (hostname === config.tunnelRootDomain) {
    return { ok: false, code: "RESERVED_DOMAIN", message: `"${hostname}" is reserved.` };
  }

  const verification = db
    .prepare(`SELECT * FROM domain_verifications WHERE hostname = ?`)
    .get(hostname) as DomainVerificationRow | undefined;

  if (!verification || verification.verified !== 1 || verification.token_id !== token.id) {
    return {
      ok: false,
      code: "DOMAIN_NOT_ALLOWED",
      message: `"${hostname}" has not been verified for this token. Complete domain verification first.`,
    };
  }

  const reservation = getPermanentReservation(db, hostname);
  if (reservation && reservation.token_id !== token.id) {
    return {
      ok: false,
      code: "DOMAIN_ALREADY_CLAIMED",
      message: `"${hostname}" is claimed by another token.`,
    };
  }

  return { ok: true, hostname };
}

export function reserveDomainPermanently(
  db: Database.Database,
  hostname: string,
  tokenId: string
): void {
  db.prepare(
    `INSERT INTO domains (hostname, token_id, reserved_at) VALUES (?, ?, ?)
     ON CONFLICT(hostname) DO UPDATE SET token_id = excluded.token_id`
  ).run(hostname, tokenId, new Date().toISOString());
}

export function releasePermanentReservation(db: Database.Database, hostname: string): boolean {
  return db.prepare(`DELETE FROM domains WHERE hostname = ?`).run(hostname).changes > 0;
}

export function listPermanentReservations(db: Database.Database): DomainRow[] {
  return db.prepare(`SELECT * FROM domains ORDER BY reserved_at DESC`).all() as DomainRow[];
}
