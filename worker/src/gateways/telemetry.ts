// The usage-numbers collector: one POST of an already-checked report. It never
// throws and never reads the answer beyond its status, so a slow or missing
// collector can't affect anything else the Worker does.
const TIMEOUT_MS = 5000;

export interface TelemetryGateway {
  /** Sends one report; resolves to whether the collector accepted it. */
  send(report: object): Promise<boolean>;
}

export function telemetryGateway(url: string): TelemetryGateway {
  return {
    async send(report) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(report),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
  };
}
