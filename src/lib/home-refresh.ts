export function createHomeRefresh<Match, Summary, Broadcast>(handlers: {
  matches: (items: Match[]) => void;
  summary: (data: Summary) => void;
  broadcasts: (items: Broadcast[], serverTime: number) => void;
  failed: (source: "matches" | "summary", failed: boolean) => void;
}, hasSummary: boolean, hasBroadcasts: boolean) {
  const requests = new Map<string, AbortController>();
  let lastSummary = Date.now();
  let stopped = false;

  async function load<T>(source: "matches" | "summary" | "broadcasts", url: string, apply: (data: T) => void) {
    if (stopped || requests.has(source)) return;
    const controller = new AbortController();
    requests.set(source, controller);
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(url, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      if (!stopped && !controller.signal.aborted) {
        apply(data);
        if (source !== "broadcasts") handlers.failed(source, false);
      }
    } catch {
      if (!stopped && source !== "broadcasts") handlers.failed(source, true);
    } finally {
      clearTimeout(timeout);
      requests.delete(source);
    }
  }

  function broadcasts() {
    return load<{ broadcasts: Broadcast[]; serverTime: number; broadcastsUnavailable?: boolean }>(
      "broadcasts", "/api/public/home-summary?live=1", data => {
        // A VK outage can still return HTTP 200 with only locally saved videos.
        if (data.broadcastsUnavailable && hasBroadcasts) return;
        handlers.broadcasts(data.broadcasts, data.serverTime);
        hasBroadcasts = data.broadcasts.length > 0;
      },
    );
  }

  return {
    broadcasts,
    refresh() {
      void load<Match[]>("matches", "/api/public/home-matches", handlers.matches);
      void broadcasts();
      if (!hasSummary || Date.now() - lastSummary >= 300_000) {
        void load<Summary>("summary", "/api/public/home-summary?league=1", data => {
          handlers.summary(data);
          hasSummary = true;
          lastSummary = Date.now();
        });
      }
    },
    stop() {
      stopped = true;
      for (const controller of requests.values()) controller.abort();
    },
  };
}
