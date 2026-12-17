import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PUT } from "./route";

const database = vi.hoisted(() => {
  const deleteMany = vi.fn();
  const tx = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    match: { updateMany: vi.fn(), update: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn() },
    auditLog: { findUnique: vi.fn(), create: vi.fn() },
    assist: { deleteMany },
    goal: { deleteMany, create: vi.fn() },
    penalty: { deleteMany, createMany: vi.fn() },
    penaltyShot: { deleteMany, create: vi.fn() },
    matchRoster: { deleteMany, createMany: vi.fn() },
    playerStatistic: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    teamEntry: { findMany: vi.fn() },
    teamStatistic: { upsert: vi.fn() },
    standing: { deleteMany, createMany: vi.fn() },
  };
  return { tx, findMatch: vi.fn(), findRoster: vi.fn(), findRevision: vi.fn(), findArchive: vi.fn(), transaction: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ currentSession: () => ({ userId: "editor", name: "Секретарь" }) }));
vi.mock("@/lib/admin-guard", () => ({ withAdmin: (handler: unknown) => handler }));
vi.mock("@/lib/prisma", () => ({
  prisma: { match: { findUnique: database.findMatch }, auditLog: { findUnique: database.findRevision, findFirst: database.findArchive }, rosterEntry: { findMany: database.findRoster }, $transaction: database.transaction },
}));
vi.mock("@/lib/player-suspensions", () => ({ getPlayerSuspensionStates: () => new Map() }));

const version = new Date("2026-11-10T00:00:00Z");
const match = { id: "match", divisionId: "division", homeTeamEntryId: "home", awayTeamEntryId: "away", updatedAt: version };

function save(protocolData: Record<string, unknown>, status = "FINAL", rosterEntryIds: string[] = [], events: Record<string, unknown> = {}) {
  return PUT(new NextRequest("http://localhost/api/admin/match-protocol", {
    method: "PUT",
    body: JSON.stringify({ matchId: match.id, expectedUpdatedAt: version.toISOString(), status, protocolData, rosterEntryIds, ...events }),
  }));
}

describe("match protocol", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    database.tx.$queryRaw.mockReset().mockResolvedValue([]);
    database.tx.auditLog.findUnique.mockReset().mockResolvedValue(null);
    database.findRevision.mockReset().mockResolvedValue(null);
    database.findMatch.mockResolvedValue(match);
    database.transaction.mockImplementation((callback) => callback(database.tx));
    database.tx.match.updateMany.mockResolvedValue({ count: 1 });
    database.tx.match.update.mockResolvedValue({ updatedAt: version });
    database.tx.teamEntry.findMany.mockResolvedValue([{ id: "home" }, { id: "away" }]);
    database.tx.match.findMany.mockImplementation(() => {
      const saved = database.tx.match.update.mock.lastCall?.[0].data;
      return [{ ...match, ...saved, penalties: [] }];
    });
  });

  it("asks for the reason before changing a finished protocol", async () => {
    database.findMatch.mockResolvedValue({ ...match, status: "FINAL" });
    const response = await save({ manualScore: { home: 3, away: 1 } });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Укажите причину изменения завершённого матча." });
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("records the score correction and returns the same result after a lost response", async () => {
    database.findMatch.mockResolvedValue({ ...match, status: "FINAL" });
    database.tx.match.findUniqueOrThrow
      .mockResolvedValueOnce({ homeScore: 2, awayScore: 1, goals: [{ id: "original-goal" }] })
      .mockResolvedValueOnce({ homeScore: 3, awayScore: 1, goals: [] });
    const details = { editReason: "Уточнён бумажный протокол" };
    const manualScore = { home: 3, away: 1 };
    const saved = await (await save({ manualScore }, "FINAL", [], details)).json();
    const recorded = database.tx.auditLog.create.mock.lastCall?.[0].data;

    expect(recorded).toMatchObject({
      entityId: match.id, userId: "editor",
      before: { homeScore: 2, goals: [{ id: "original-goal" }] },
      after: { editor: "Секретарь", reason: details.editReason, snapshot: { homeScore: 3 }, response: saved },
    });

    database.findMatch.mockResolvedValue({ ...match, status: "FINAL", updatedAt: new Date(version.getTime() + 1) });
    database.findRevision.mockResolvedValue({ after: recorded.after });
    expect(await (await save({ manualScore }, "FINAL", [], details)).json()).toEqual(saved);
    expect(database.tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(database.transaction).toHaveBeenCalledTimes(1);
  });

  it("requires explicit confirmation before setting a technical result", async () => {
    database.findMatch.mockResolvedValue({ ...match, status: "FINAL", resultType: "NORMAL" });
    const response = await save({ technicalWinnerTeamEntryId: "away" }, "FINAL", [], {
      resultType: "TECHNICAL", editReason: "Решение лиги",
    });

    expect(response.status).toBe(400);
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("keeps all stored events when the technical result is confirmed", async () => {
    database.findMatch.mockResolvedValue({ ...match, status: "FINAL", resultType: "NORMAL" });
    database.tx.match.findUniqueOrThrow.mockResolvedValue({ homeScore: 2, awayScore: 1 });
    const response = await save({ technicalWinnerTeamEntryId: "away" }, "FINAL", [], {
      resultType: "TECHNICAL", editReason: "Решение лиги", confirmResultChange: true,
    });

    expect(response.status).toBe(200);
    expect(database.tx.goal.deleteMany).not.toHaveBeenCalledWith({ where: { matchId: match.id } });
    expect(database.tx.matchRoster.deleteMany).not.toHaveBeenCalledWith({ where: { matchId: match.id } });
    expect(database.tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "TECHNICAL_RESULT" }),
    }));
  });

  it("restores the archived score without replacing match events", async () => {
    database.findMatch.mockResolvedValue({ ...match, status: "FINAL", resultType: "TECHNICAL" });
    database.findArchive.mockResolvedValue({ before: {
      status: "FINAL", homeScore: 4, awayScore: 2, periodScores: [{ home: 4, away: 2 }],
      protocolData: { manualScore: { home: 4, away: 2 } }, resultNote: "Исходная запись",
    } });
    database.tx.match.findUniqueOrThrow.mockResolvedValue({ homeScore: 4, awayScore: 2 });
    const response = await save({}, "FINAL", [], {
      resultType: "NORMAL", editReason: "Техническое решение отменено", confirmResultChange: true,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ resultType: "NORMAL", score: { home: 4, away: 2 } });
    expect(database.tx.goal.deleteMany).not.toHaveBeenCalledWith({ where: { matchId: match.id } });
    expect(database.tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "RESTORE_RESULT" }),
    }));
  });

  it("persists a final score without goal events and updates the standings", async () => {
    const manualScore = { home: 4, away: 0 };
    const response = await save({ manualScore });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ score: manualScore, periodScores: [] });
    expect(database.tx.match.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "FINAL", homeScore: 4, awayScore: 0, protocolData: expect.objectContaining({ manualScore }) }),
    }));
    expect(database.tx.goal.create).not.toHaveBeenCalled();
    expect(database.tx.teamStatistic.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { teamEntryId: "home" },
      update: expect.objectContaining({ wins: 1, goalsFor: 4, goalsAgainst: 0 }),
    }));
  });

  it.each(["ШБ", 0])("persists a missed shot and awarded penalty shot (%s) without player contributions", async (minutes) => {
    database.findRoster.mockResolvedValue([
      { id: "shooter-roster", playerId: "shooter", teamEntryId: "home", matchRosters: [{ id: "a" }] },
      { id: "penalized-roster", playerId: "penalized", teamEntryId: "away", matchRosters: [{ id: "b" }] },
    ]);
    const response = await save({}, "LIVE", ["shooter-roster", "penalized-roster"], {
      goals: [{ teamEntryId: "home", scorerId: "shooter", situation: "PENALTY_SHOT", penaltyShotOutcome: "miss", clockSeconds: 120 }],
      penalties: [{ teamEntryId: "away", playerId: "penalized", minutes, reason: "Подножка", clockSeconds: 120 }],
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ score: { home: 0, away: 0 } });
    expect(database.tx.goal.create).not.toHaveBeenCalled();
    expect(database.tx.match.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ protocolData: expect.objectContaining({ statContributions: [] }) }) }));
    expect(database.tx.penaltyShot.create).toHaveBeenCalledWith({ data: expect.objectContaining({ phase: "IN_GAME", scored: false, playerId: "shooter" }) });
    expect(database.tx.penalty.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ minutes: 0, playerId: "penalized", reason: "Подножка" })] });
  });

  it("rejects invalid minutes instead of silently assigning two minutes", async () => {
    expect((await save({}, "LIVE", [], { penalties: [{ teamEntryId: "home", minutes: "ошибка" }] })).status).toBe(400);
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("keeps a saved score unless explicitly returned to goal-based scoring", async () => {
    const manualScore = { home: 4, away: 0 };
    database.findMatch.mockResolvedValue({ ...match, protocolData: { manualScore } });
    expect(await (await save({ staffNote: "Секретарь" })).json()).toMatchObject({ score: manualScore });
    expect(await (await save({ manualScore: null })).json()).toMatchObject({ score: { home: 0, away: 0 } });
  });

  it("rebuilds player totals from persisted events when saving an imported match without a statistics snapshot", async () => {
    database.findMatch.mockResolvedValue({ ...match, protocolData: { eventClockVersion: 1 } });
    database.findRoster.mockResolvedValue([
      { id: "roster", playerId: "scorer", teamEntryId: "home", matchRosters: [{ id: "appearance" }] },
    ]);
    database.tx.goal.create.mockResolvedValue({ id: "goal" });
    database.tx.playerStatistic.findUnique.mockResolvedValue({ id: "statistics" });
    const contribution = { teamEntryId: "home", playerId: "scorer", games: 1, goals: 1, assists: 0, penaltyMinutes: 0 };
    database.tx.$queryRaw.mockResolvedValueOnce([contribution]).mockResolvedValueOnce([contribution]);

    const response = await save({}, "FINAL", ["roster"], {
      goals: [{ teamEntryId: "home", scorerId: "scorer" }],
    });

    expect(response.status).toBe(200);
    expect(database.tx.playerStatistic.update).not.toHaveBeenCalled();
    const rebuild = database.tx.$queryRaw.mock.calls.findIndex(([query]) =>
      query.text?.includes('INSERT INTO "PlayerStatistic"'));
    expect(rebuild).toBeGreaterThanOrEqual(0);
    expect(database.tx.$queryRaw.mock.calls[rebuild][0].values).toEqual([
      match.divisionId, JSON.stringify([contribution]),
    ]);
    expect(database.tx.$queryRaw.mock.invocationCallOrder[rebuild]).toBeGreaterThan(
      database.tx.match.update.mock.invocationCallOrder[0],
    );
  });

  it("rejects incomplete, non-final and drawn playoff scores before writing", async () => {
    expect((await save({ manualScore: { home: 2 } })).status).toBe(400);
    expect((await save({ manualScore: { home: 2, away: 1 } }, "LIVE")).status).toBe(400);
    database.findMatch.mockResolvedValue({ ...match, isPlayoff: true });
    expect((await save({ manualScore: { home: 1, away: 1 } })).status).toBe(400);
    expect(database.transaction).not.toHaveBeenCalled();
  });

  it("preserves archived players already present in a saved match roster", async () => {
    database.findRoster.mockResolvedValue([{ id: "roster", playerId: "archived", teamEntryId: "home", matchRosters: [{ id: "appearance" }] }]);
    expect((await save({}, "SCHEDULED", ["roster"])).status).toBe(200);
    expect(database.tx.$queryRaw).not.toHaveBeenCalled();
    expect(database.tx.matchRoster.createMany).toHaveBeenCalledWith({
      data: [{ matchId: match.id, rosterEntryId: "roster", numberOverride: null }],
    });
  });

  it("blocks newly adding an archived player before rewriting match history", async () => {
    database.findRoster.mockResolvedValue([{ id: "roster", playerId: "archived", teamEntryId: "home", matchRosters: [] }]);
    database.tx.$queryRaw.mockResolvedValue([]);
    await expect(save({}, "SCHEDULED", ["roster"])).rejects.toMatchObject({ name: "WriteConflict" });
    expect(database.tx.matchRoster.deleteMany).not.toHaveBeenCalled();
    expect(database.tx.goal.deleteMany).not.toHaveBeenCalled();
  });
});
