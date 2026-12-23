import { describe, expect, it, vi } from "vitest";
import { getDivisionGoalieStatistics } from "./goalie-protocol-statistics";
import { goalieStatisticKey } from "./domain/match-goalies";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: { match: { findMany } } }));

function match(divisionId: string, shotsAgainst: number) {
  return {
    divisionId, status: "FINAL", resultType: "NORMAL", isPlayoff: false,
    homeTeamEntryId: "home", awayTeamEntryId: "away", homeScore: 0, awayScore: 0,
    goals: [], legacyEvents: [], penaltyShots: [],
    protocolData: {
      goalieStints: [{ teamEntryId: "home", playerId: "g", from: "00:00", to: "60:00", shotsAgainst }],
    },
  };
}

describe("homepage goalie statistics", () => {
  it("loads once per request, isolates divisions and reads protocol corrections immediately", async () => {
    findMany.mockResolvedValueOnce([match("a", 12), match("b", 20), match("a", 8)])
      .mockResolvedValueOnce([match("a", 15), match("b", 20), match("a", 8)]);
    const key = goalieStatisticKey("home", "g");
    const first = await getDivisionGoalieStatistics(["a", "b"]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      divisionId: { in: ["a", "b"] }, status: "FINAL", resultType: { not: "TECHNICAL" },
    });
    expect(first.get("a")?.get(key)).toMatchObject({ games: 2, shotsAgainst: 20 });
    expect(first.get("b")?.get(key)).toMatchObject({ games: 1, shotsAgainst: 20 });
    const updated = await getDivisionGoalieStatistics(["a", "b"]);
    expect(updated.get("a")?.get(key)?.shotsAgainst).toBe(23);
    expect(updated.get("b")?.get(key)?.shotsAgainst).toBe(20);
  });
});
