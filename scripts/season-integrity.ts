import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import type { Prisma } from "@prisma/client";
import { competitionPublicPath, getDivisionPage, publicSlug } from "../src/lib/division-page";
import { prisma } from "../src/lib/prisma";
import { compareSeasonSnapshots, type SeasonRecord, type SeasonSnapshot } from "../src/lib/season-integrity-snapshot";
import { isEligibleForGoalieRanking } from "../src/lib/statistics-categories";
import { getGoalieProtocolStatistics } from "../src/lib/goalie-protocol-statistics";
import { previewPlayerStatisticsQuery } from "../src/lib/rebuild-player-statistics";
import { inspectSeasonResults, type SkaterDifference } from "../src/lib/season-integrity-diagnostics";

async function capture(): Promise<SeasonSnapshot> {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    throw new Error("Укажите восстановленную локальную копию БД.");

  const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const capturedAt = new Date().toISOString();
  const { activeSeason, records } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
    const active = await tx.season.findMany({ where: { isActive: true }, select: { slug: true } });
    if (active.length !== 1) throw new Error("В базе должен быть один активный сезон.");

    const records = await tx.$queryRaw<SeasonRecord[]>`
      WITH division_scope AS (
        SELECT d.id, ARRAY[s.slug,c.slug,d.slug] AS scope
        FROM "Division" d JOIN "Competition" c ON c.id=d."competitionId"
        JOIN "Season" s ON s.id=c."seasonId"
      ), team_scope AS (
        SELECT e.id, d.scope || e.id AS scope
        FROM "TeamEntry" e JOIN division_scope d ON d.id=e."divisionId"
      ), match_scope AS (
        SELECT m.id, d.scope || ARRAY[m."homeTeamEntryId",m."awayTeamEntryId",m.id] AS scope
        FROM "Match" m JOIN division_scope d ON d.id=m."divisionId"
      )
      SELECT 'match' AS kind, m.id AS key, ctx.scope, to_jsonb(m) - ARRAY['createdAt','updatedAt'] AS value
      FROM "Match" m JOIN match_scope ctx ON ctx.id=m.id
      UNION ALL SELECT 'match-roster', r."rosterEntryId", ctx.scope, to_jsonb(r) - 'id'
      FROM "MatchRoster" r JOIN match_scope ctx ON ctx.id=r."matchId"
      UNION ALL SELECT 'goal', e.id, ctx.scope, to_jsonb(e)
      FROM "Goal" e JOIN match_scope ctx ON ctx.id=e."matchId"
      UNION ALL SELECT 'assist', e.id, ctx.scope, to_jsonb(e)
      FROM "Assist" e JOIN match_scope ctx ON ctx.id=e."matchId"
      UNION ALL SELECT 'penalty', e.id, ctx.scope, to_jsonb(e)
      FROM "Penalty" e JOIN match_scope ctx ON ctx.id=e."matchId"
      UNION ALL SELECT 'penalty-shot', e.id, ctx.scope, to_jsonb(e)
      FROM "PenaltyShot" e JOIN match_scope ctx ON ctx.id=e."matchId"
      UNION ALL SELECT 'legacy-event', e.id, ctx.scope, to_jsonb(e)
      FROM "LegacyMatchEvent" e JOIN match_scope ctx ON ctx.id=e."matchId"
      UNION ALL SELECT 'roster', r."playerId", ctx.scope, to_jsonb(r) - ARRAY['createdAt','updatedAt']
      FROM "RosterEntry" r JOIN team_scope ctx ON ctx.id=r."teamEntryId"
      UNION ALL SELECT 'team-statistic', a."teamEntryId", ctx.scope, to_jsonb(a) - ARRAY['id','updatedAt']
      FROM "TeamStatistic" a JOIN team_scope ctx ON ctx.id=a."teamEntryId"
      UNION ALL SELECT 'player-statistic', a."playerId", ctx.scope, to_jsonb(a) - ARRAY['id','updatedAt']
      FROM "PlayerStatistic" a JOIN team_scope ctx ON ctx.id=a."teamEntryId"
      UNION ALL SELECT 'stored-standing', a."teamEntryId", ctx.scope, to_jsonb(a) - ARRAY['id','updatedAt']
      FROM "Standing" a JOIN team_scope ctx ON ctx.id=a."teamEntryId"
      ORDER BY kind, scope, key
    `;
    return { activeSeason: active[0].slug, records };
  }, { timeout: 60_000 });

  const publishedHistory = await prisma.division.findMany({
    where: { matches: { some: { status: "FINAL" } }, competition: { season: { isActive: false } } },
    orderBy: [{ competition: { season: { startsAt: "desc" } } }, { id: "asc" }],
    select: { id: true },
    take: 1,
  });
  const divisions = await prisma.division.findMany({
    where: { OR: [{ competition: { season: { isActive: true } } }, { id: { in: publishedHistory.map((division) => division.id) } }] },
    select: {
      id: true, slug: true, name: true,
      competition: { select: { name: true, type: true, slug: true, season: { select: { slug: true } } } },
    },
    orderBy: [{ competitionId: "asc" }, { id: "asc" }],
  });
  for (const { id, slug, name, competition } of divisions) {
    const scope = [competition.season.slug, competition.slug, slug];
    const page = await getDivisionPage(scope[0], competitionPublicPath(competition.name, competition.type), publicSlug(name));
    if (!page) throw new Error(`Турнирная таблица недоступна: ${scope.join("/")}`);
    records.push({ kind: "division", key: id, scope, value: {} });
    for (const { id: teamId, rank, games, wins, draws, losses, goalsFor, goalsAgainst, points } of page.teams) {
      records.push({ kind: "table", key: teamId, scope: [...scope, teamId], value: { rank, games, wins, draws, losses, goalsFor, goalsAgainst, points } });
    }
    for (const player of page.statistics) {
      const { key, name: _name, photoUrl: _photo, teamName: _team, ...stats } = player;
      const value: Prisma.JsonObject = { ...stats, eligibleForGoalieRanking: isEligibleForGoalieRanking(player) };
      records.push({ kind: "public-player-statistic", key, scope: [...scope, player.teamSlug], value });
    }
  }

  return { metadata: { revision, capturedAt, activeSeason }, records };
}

async function main() {
  const [action, ...paths] = process.argv.slice(2);
  if (action === "capture" && paths.length === 1) {
    const snapshot = await capture();
    await writeFile(paths[0], JSON.stringify(snapshot, null, 2), { flag: "wx" });
    console.log(`Сезон ${snapshot.metadata.activeSeason}, записей ${snapshot.records.length}`);
    return;
  }
  if (action === "diagnose" && paths.length === 1) {
    const snapshot = await capture();
    const [teams, stages, references, divisions] = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
      const select = { id: true, divisionId: true };
      return Promise.all([
        tx.teamEntry.findMany({ select }),
        tx.matchStage.findMany({ select }),
        tx.legacyImportMap.findMany({ where: { entityType: "match" }, select: { entityId: true, source: true, legacyId: true } }),
        tx.division.findMany({ select: { id: true, slug: true, competition: { select: { slug: true, season: { select: { slug: true } } } } }, orderBy: { id: "asc" } }),
      ]);
    });
    const skaters = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
      const differences: SkaterDifference[] = [];
      for (const { id, slug, competition } of divisions) {
        const scope = [competition.season.slug, competition.slug, slug];
        const rows = await tx.$queryRaw<Omit<SkaterDifference, "scope">[]>(previewPlayerStatisticsQuery(id));
        differences.push(...rows.map((row) => ({ ...row, scope })));
      }
      return differences;
    }, { timeout: 60_000 });
    const goalieProtocols = await getGoalieProtocolStatistics({});
    const findings = inspectSeasonResults(snapshot.records, { teams, stages, references }, skaters, goalieProtocols);
    const counts: Record<string, number> = {};
    for (const finding of findings) counts[finding.kind] = (counts[finding.kind] ?? 0) + 1;
    await writeFile(paths[0], JSON.stringify({ metadata: snapshot.metadata, counts, findings }, null, 2), { flag: "wx" });
    console.log(JSON.stringify(counts));
    return;
  }
  if (action === "compare" && paths.length === 3) {
    const [before, after] = await Promise.all(paths.slice(0, 2).map(async (path) =>
      JSON.parse(await readFile(path, "utf8")) as SeasonSnapshot,
    ));
    const differences = compareSeasonSnapshots(before, after);
    await writeFile(paths[2], JSON.stringify({ count: differences.length, differences }, null, 2), { flag: "wx" });
    console.log(`Расхождений: ${differences.length}`);
    if (differences.length) process.exitCode = 1;
    return;
  }
  throw new Error("Использование: season-integrity.ts capture <снимок> | compare <до> <после> <отчёт> | diagnose <отчёт>");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Ошибка сверки");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
