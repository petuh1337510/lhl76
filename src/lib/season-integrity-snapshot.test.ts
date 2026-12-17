import { describe, expect, it } from "vitest";
import { compareSeasonSnapshots, type SeasonSnapshot } from "./season-integrity-snapshot";

describe("сверка результатов сезона", () => {
  const snapshot: SeasonSnapshot = {
    metadata: { revision: "a1", capturedAt: "2026-12-17T00:00:00Z", activeSeason: "2026-27" },
    records: [
      { kind: "match", key: "match-17", scope: ["2026-27", "championship", "division-3", "home-entry", "away-entry"], value: { homeScore: 2, awayScore: 1 } },
      { kind: "table", key: "team-3", scope: ["2026-27", "championship", "division-3", "home-entry"], value: { points: 2, rank: 1 } },
    ],
  };

  it("сравнивает спортивные данные независимо от версии выгрузки и порядка полей", () => {
    const after: SeasonSnapshot = {
      metadata: { ...snapshot.metadata, revision: "b2", capturedAt: "2026-12-18T00:00:00Z" },
      records: [
        snapshot.records[1],
        { ...snapshot.records[0], value: { awayScore: 1, homeScore: 2 } },
      ],
    };

    expect(compareSeasonSnapshots(snapshot, after)).toEqual([]);
  });

  it("показывает конкретный матч и строку таблицы при расхождении", () => {
    const after: SeasonSnapshot = {
      ...snapshot,
      records: [
        { ...snapshot.records[0], value: { homeScore: 3, awayScore: 1 } },
        { ...snapshot.records[1], value: { points: 4, rank: 1 } },
      ],
    };

    expect(compareSeasonSnapshots(snapshot, after)).toMatchObject([
      { kind: "match", key: "match-17", scope: snapshot.records[0].scope, change: "modified", before: { homeScore: 2 }, after: { homeScore: 3 } },
      { kind: "table", key: "team-3", scope: snapshot.records[1].scope, change: "modified", before: { points: 2 }, after: { points: 4 } },
    ]);
  });

  it("включает добавленные и исчезнувшие записи, в том числе архивные", () => {
    const older = { ...snapshot.records[0], key: "old-match", scope: ["2023-24", "championship", "division-1"] };
    const after = { ...snapshot, records: [older, snapshot.records[1]] };

    expect(compareSeasonSnapshots(snapshot, after)).toMatchObject([
      { key: "match-17", change: "removed" },
      { key: "old-match", scope: older.scope, change: "added" },
    ]);
  });

  it("отклоняет снимки двух разных активных сезонов", () => {
    const after = { ...snapshot, metadata: { ...snapshot.metadata, activeSeason: "2027-28" } };
    expect(() => compareSeasonSnapshots(snapshot, after)).toThrow("активного сезона");
  });
});
