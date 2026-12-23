import { afterEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ broadcasts: vi.fn(), snapshot: vi.fn(async () => [{ version: "1:1:", boot: "test" }]), summary: vi.fn(async () => ({ teams: [], leaders: [] })) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: m.snapshot } }));
vi.mock("@/lib/public-site-context", () => ({ getPublicSiteContext: async () => ({ divisions: [{ id: "division", name: "Старт" }] }) }));
vi.mock("@/lib/home-division-summary", () => ({ getHomeDivisionSummary: m.summary }));
vi.mock("@/lib/goalie-protocol-statistics", () => ({ getDivisionGoalieStatistics: async () => new Map() }));
vi.mock("@/lib/home-editorial", () => ({ getHomeEditorial: async () => ({ news: [], homepageContent: [], laureates: [] }) }));
vi.mock("@/lib/public-broadcasts", () => ({ getPublicBroadcasts: m.broadcasts }));
import { getHomeSummary } from "./public-home-summary";
afterEach(() => vi.useRealTimers());
describe("initial homepage latency", () => {
  it("returns page content without waiting for a slow VK catalogue", async () => {
    vi.useFakeTimers();
    m.broadcasts.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve([]), 10000)));
    let result: unknown;
    const pending = getHomeSummary(false, { includeBroadcasts: false }).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(100);
    expect(result).toMatchObject({ broadcasts: [], broadcastsDeferred: true, news: [], divisions: [{ name: "Старт" }] });
    await pending;
    expect(m.broadcasts).not.toHaveBeenCalled();
  });
});

it("reuses only a stable snapshot and refreshes when an older transaction commits", async () => {
  const read = () => getHomeSummary(false, { includeBroadcasts: false });
  const version = (version: string) => [{ version, boot: "test" }];
  m.summary.mockClear();
  m.snapshot.mockResolvedValue(version("2:5:2,3"));
  await read();
  await read();
  expect(m.summary).toHaveBeenCalledTimes(1);
  m.snapshot.mockResolvedValueOnce(version("2:5:2")).mockResolvedValue(version("5:5:"));
  await read();
  await read();
  await read();
  expect(m.summary).toHaveBeenCalledTimes(3);
});
