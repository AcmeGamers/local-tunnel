export class Metrics {
  activeHttpRequests = 0;
  activeWebsockets = 0;
  bytesUploaded = 0;
  bytesDownloaded = 0;
  authenticationFailures = 0;
  reconnectionCount = 0;
  private requestDurationsMs: number[] = [];

  recordRequestDuration(ms: number): void {
    this.requestDurationsMs.push(ms);
    if (this.requestDurationsMs.length > 1000) this.requestDurationsMs.shift();
  }

  private avgRequestDurationMs(): number {
    if (this.requestDurationsMs.length === 0) return 0;
    const sum = this.requestDurationsMs.reduce((a, b) => a + b, 0);
    return sum / this.requestDurationsMs.length;
  }

  toPrometheusText(activeAgents: number, activeTunnels: number): string {
    const lines: string[] = [
      `# TYPE active_agents gauge`,
      `active_agents ${activeAgents}`,
      `# TYPE active_tunnels gauge`,
      `active_tunnels ${activeTunnels}`,
      `# TYPE active_http_requests gauge`,
      `active_http_requests ${this.activeHttpRequests}`,
      `# TYPE active_websockets gauge`,
      `active_websockets ${this.activeWebsockets}`,
      `# TYPE request_duration_ms gauge`,
      `request_duration_ms ${this.avgRequestDurationMs().toFixed(2)}`,
      `# TYPE bytes_uploaded counter`,
      `bytes_uploaded ${this.bytesUploaded}`,
      `# TYPE bytes_downloaded counter`,
      `bytes_downloaded ${this.bytesDownloaded}`,
      `# TYPE authentication_failures counter`,
      `authentication_failures ${this.authenticationFailures}`,
      `# TYPE reconnection_count counter`,
      `reconnection_count ${this.reconnectionCount}`,
    ];
    return lines.join("\n") + "\n";
  }

  toJSON(activeAgents: number, activeTunnels: number) {
    return {
      active_agents: activeAgents,
      active_tunnels: activeTunnels,
      active_http_requests: this.activeHttpRequests,
      active_websockets: this.activeWebsockets,
      request_duration_ms_avg: this.avgRequestDurationMs(),
      bytes_uploaded: this.bytesUploaded,
      bytes_downloaded: this.bytesDownloaded,
      authentication_failures: this.authenticationFailures,
      reconnection_count: this.reconnectionCount,
    };
  }
}
