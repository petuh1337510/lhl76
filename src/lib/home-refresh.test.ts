import { afterEach, expect, it, vi } from "vitest";
import { createHomeRefresh } from "./home-refresh";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps live scores updating through slow, failed and partial VK responses", async () => {
  vi.useFakeTimers();
  const matches = vi.fn(), broadcasts = vi.fn(), summary = vi.fn(), failed = vi.fn();
  let score = 0;
  let release!: (response: Response) => void;
  const delayed = new Promise<Response>(resolve => { release = resolve; });
  const video = vi.fn()
    .mockResolvedValueOnce(Response.json({ broadcasts: ["first"] }))
    .mockReturnValueOnce(delayed)
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ broadcastsUnavailable: true, broadcasts: [] }))
    .mockResolvedValueOnce(Response.json({ broadcasts: [] }));
  vi.stubGlobal("fetch", (url: string) => {
    if (url.endsWith("home-matches")) return Response.json([++score]);
    if (url.endsWith("league=1")) return Response.json({ divisions: [] });
    return video();
  });
  const poll = createHomeRefresh({ matches, broadcasts, summary, failed }, true, false);
  await poll.broadcasts();
  await vi.advanceTimersByTimeAsync(300_000);
  poll.refresh();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(matches).toHaveBeenLastCalledWith([1]);
  expect(summary).toHaveBeenCalledOnce();
  poll.refresh();
  await vi.advanceTimersByTimeAsync(0);
  expect(matches).toHaveBeenLastCalledWith([2]);
  expect(video).toHaveBeenCalledTimes(2);
  release(new Response(null, { status: 504 }));
  await vi.advanceTimersByTimeAsync(0);
  for (const n of [3, 4]) {
    poll.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(matches).toHaveBeenLastCalledWith([n]);
    expect(broadcasts).toHaveBeenCalledTimes(1);
    expect(broadcasts.mock.calls[0][0]).toEqual(["first"]);
  }
  expect(failed).not.toHaveBeenCalledWith("matches", true);
  poll.refresh();
  await vi.advanceTimersByTimeAsync(0);
  expect(broadcasts.mock.calls[1][0]).toEqual([]);
  poll.stop();
});
