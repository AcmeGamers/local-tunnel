import crypto from "node:crypto";
import type { ServerResponse } from "node:http";
import type { ActiveTunnel } from "./tunnel-registry.js";

function timingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Still run a comparison of equal-length buffers so the failure path takes
    // roughly constant time regardless of the real password's length.
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Returns true if the request supplies the tunnel's configured access password (or none is required). */
export function isAuthorizedForTunnel(tunnel: ActiveTunnel, authorizationHeader: string | undefined): boolean {
  if (!tunnel.accessPassword) return true;
  if (!authorizationHeader?.startsWith("Basic ")) return false;

  let decoded: string;
  try {
    decoded = Buffer.from(authorizationHeader.slice("Basic ".length), "base64").toString("utf8");
  } catch {
    return false;
  }

  const separatorIndex = decoded.indexOf(":");
  const password = separatorIndex === -1 ? decoded : decoded.slice(separatorIndex + 1);
  return timingSafeEqual(password, tunnel.accessPassword);
}

export function sendBasicAuthChallenge(res: ServerResponse, hostname: string): void {
  res.writeHead(401, {
    "content-type": "application/json",
    "www-authenticate": `Basic realm="${hostname}"`,
  });
  res.end(JSON.stringify({ error: "UNAUTHORIZED", message: "This tunnel is password-protected." }));
}
