import { describe, expect, it } from "vitest";
import { inspectSeasonResults } from "./season-integrity-diagnostics";
import type { SeasonRecord } from "./season-integrity-snapshot";

describe("сверка результатов с протоколами", () => {
  const scope = ["2026-27", "championship", "division"];
  const records: SeasonRecord[] = [
    { kind: "match", key: "match-1", scope: [...scope, "home", "away", "match-1"], value: {
      divisionId: "division-id", stageId: "stage", slug: "game-1", status: "FINAL", resultType: "TECHNICAL",
      homeTeamEntryId: "home", awayTeamEntryId: "away", protocolData: { technicalWinnerTeamEntryId: "outside" },
    } },
    { kind: "stored-standing", key: "home", scope: [...scope, "home"], value: { points: 2, rank: 1 } },
    { kind: "table", key: "home", scope: [...scope, "home"], value: { points: 0, rank: 2 } },
  ];
  const context = {
    teams: [{ id: "home", divisionId: "division-id" }, { id: "away", divisionId: "wrong-division" }],
    stages: [{ id: "stage", divisionId: "wrong-division" }],
    references: [{ entityId: "match-1", source: "joomsport", legacyId: "42" }],
  };

  it("выводит неверного технического победителя и неверную привязку к дивизиону", () => {
    const findings = inspectSeasonResults(records, context, []);
    expect(findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "technical-winner", before: "outside", comparison: ["home", "away"],
        matches: [expect.objectContaining({ id: "match-1", primarySource: null, archiveReference: { source: "joomsport", legacyId: "42" } })] }),
      expect.objectContaining({ kind: "match-scope", before: { home: "division-id", away: "wrong-division", stage: "wrong-division" } }),
    ]));
  });

  it("выявляет отсутствующую строку вратаря с подтверждением по игровому протоколу", () => {
    const valid = { ...records[0], value: { ...records[0].value, resultType: "NORMAL", protocolData: {
      goalieStints: [{ teamEntryId: "home", playerId: "goalie" }],
    } } };
    expect(inspectSeasonResults([valid], context, [], new Map([
      ["home:goalie", { games: 1, seconds: 3600, goalsAgainst: 1, shotsAgainst: 15, shutouts: 0 }],
    ]))).toContainEqual(expect.objectContaining({
      kind: "goalie-statistic", subject: "goalie", before: null, comparison: expect.objectContaining({ goalieGames: 1 }),
      matches: [expect.objectContaining({ id: "match-1" })],
    }));
  });

  it("показывает опубликованные и сохранённые значения таблицы", () => {
    expect(inspectSeasonResults(records, context, [])).toContainEqual(expect.objectContaining({
      kind: "standing", subject: "home", before: { points: 2, rank: 1 }, comparison: { points: 0, rank: 2 },
      matches: [expect.objectContaining({ id: "match-1" })],
    }));
  });
});
