import type { ServerResponse } from "node:http";
import type WebSocket from "ws";

export type PendingHttpRequest = {
  res: ServerResponse;
  timeoutTimer: NodeJS.Timeout;
  startedAt: number;
  responseStarted: boolean;
};

export type PendingWsSocket = {
  ws: WebSocket;
};

export type ActiveTunnel = {
  tunnelId: string;
  tunnelName: string;
  assignedDomain: string;
  tokenId: string;
  socket: WebSocket;
  connectedAt: Date;
  lastHeartbeatAt: Date;
  status: "connected" | "draining";
  drainTimer?: NodeJS.Timeout;
  pendingRequests: Map<string, PendingHttpRequest>;
  pendingSockets: Map<string, PendingWsSocket>;
  accessPassword?: string;
};

export class TunnelRegistry {
  private readonly tunnelsById = new Map<string, ActiveTunnel>();
  private readonly tunnelsByName = new Map<string, ActiveTunnel>();
  private readonly tunnelsByDomain = new Map<string, ActiveTunnel>();

  getById(tunnelId: string): ActiveTunnel | undefined {
    return this.tunnelsById.get(tunnelId);
  }

  getByDomain(hostname: string): ActiveTunnel | undefined {
    return this.tunnelsByDomain.get(hostname);
  }

  getByName(tunnelName: string): ActiveTunnel | undefined {
    return this.tunnelsByName.get(tunnelName);
  }

  countForToken(tokenId: string): number {
    let count = 0;
    for (const tunnel of this.tunnelsById.values()) {
      if (tunnel.tokenId === tokenId) count += 1;
    }
    return count;
  }

  canClaimName(tunnelName: string, tokenId: string): boolean {
    const existing = this.tunnelsByName.get(tunnelName);
    return !existing || existing.tokenId === tokenId;
  }

  canClaimDomain(hostname: string, tokenId: string): boolean {
    const existing = this.tunnelsByDomain.get(hostname);
    return !existing || existing.tokenId === tokenId;
  }

  register(params: {
    tunnelId: string;
    tunnelName: string;
    assignedDomain: string;
    tokenId: string;
    socket: WebSocket;
    accessPassword?: string;
  }): ActiveTunnel {
    const previousByName = this.tunnelsByName.get(params.tunnelName);
    if (previousByName && previousByName.tokenId === params.tokenId) {
      this.remove(previousByName.tunnelId);
    }
    const previousByDomain = this.tunnelsByDomain.get(params.assignedDomain);
    if (previousByDomain && previousByDomain.tokenId === params.tokenId) {
      this.remove(previousByDomain.tunnelId);
    }

    const tunnel: ActiveTunnel = {
      tunnelId: params.tunnelId,
      tunnelName: params.tunnelName,
      assignedDomain: params.assignedDomain,
      tokenId: params.tokenId,
      socket: params.socket,
      connectedAt: new Date(),
      lastHeartbeatAt: new Date(),
      status: "connected",
      pendingRequests: new Map(),
      pendingSockets: new Map(),
      accessPassword: params.accessPassword,
    };

    this.tunnelsById.set(tunnel.tunnelId, tunnel);
    this.tunnelsByName.set(tunnel.tunnelName, tunnel);
    this.tunnelsByDomain.set(tunnel.assignedDomain, tunnel);

    return tunnel;
  }

  markDisconnected(tunnelId: string, graceMs: number, onExpire: (tunnelId: string) => void): void {
    const tunnel = this.tunnelsById.get(tunnelId);
    if (!tunnel) return;

    tunnel.status = "draining";
    this.failAllPending(tunnel);

    tunnel.drainTimer = setTimeout(() => {
      onExpire(tunnelId);
    }, graceMs);
  }

  remove(tunnelId: string): void {
    const tunnel = this.tunnelsById.get(tunnelId);
    if (!tunnel) return;

    if (tunnel.drainTimer) clearTimeout(tunnel.drainTimer);
    this.failAllPending(tunnel);

    this.tunnelsById.delete(tunnelId);
    if (this.tunnelsByName.get(tunnel.tunnelName)?.tunnelId === tunnelId) {
      this.tunnelsByName.delete(tunnel.tunnelName);
    }
    if (this.tunnelsByDomain.get(tunnel.assignedDomain)?.tunnelId === tunnelId) {
      this.tunnelsByDomain.delete(tunnel.assignedDomain);
    }
  }

  private failAllPending(tunnel: ActiveTunnel): void {
    for (const [requestId, pending] of tunnel.pendingRequests) {
      clearTimeout(pending.timeoutTimer);
      if (!pending.responseStarted && !pending.res.headersSent) {
        pending.res.writeHead(503, { "content-type": "application/json" });
        pending.res.end(
          JSON.stringify({
            error: "TUNNEL_OFFLINE",
            message: "The requested tunnel is not currently connected.",
          })
        );
      } else {
        pending.res.destroy();
      }
      tunnel.pendingRequests.delete(requestId);
    }

    for (const [socketId, pending] of tunnel.pendingSockets) {
      pending.ws.close(1011, "tunnel disconnected");
      tunnel.pendingSockets.delete(socketId);
    }
  }

  listActive(): ActiveTunnel[] {
    return [...this.tunnelsById.values()];
  }

  get activeAgentCount(): number {
    let count = 0;
    for (const tunnel of this.tunnelsById.values()) {
      if (tunnel.status === "connected") count += 1;
    }
    return count;
  }

  get activeTunnelCount(): number {
    return this.tunnelsById.size;
  }
}
