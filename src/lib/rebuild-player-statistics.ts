import { Prisma } from "@prisma/client";

function playerStatisticsSource(divisionId: string) {
  return Prisma.sql`
    WITH division AS (
      SELECT ${divisionId}::text AS id
    ), entries AS (
      SELECT id FROM "TeamEntry" WHERE "divisionId" = (SELECT id FROM division)
    ), matches AS (
      SELECT id, status, "homeTeamEntryId", "awayTeamEntryId"
      FROM "Match"
      WHERE "divisionId" = (SELECT id FROM division)
        AND status IN ('FINAL', 'LIVE') AND "resultType" <> 'TECHNICAL'
    ), events AS (
      SELECT DISTINCT r."matchId", e."teamEntryId", e."playerId",
        1 AS games, 0 AS goals, 0 AS assists, 0 AS penalties
      FROM "MatchRoster" r
      JOIN "RosterEntry" e ON e.id = r."rosterEntryId"
      JOIN matches m ON m.id = r."matchId" AND m.status = 'FINAL'
        AND e."teamEntryId" IN (m."homeTeamEntryId", m."awayTeamEntryId")
      UNION ALL
      SELECT g."matchId", g."teamEntryId", g."scorerId", 0, 1, 0, 0
      FROM "Goal" g JOIN matches m ON m.id = g."matchId"
        AND g."teamEntryId" IN (m."homeTeamEntryId", m."awayTeamEntryId")
      UNION ALL
      SELECT a."matchId", a."teamEntryId", a."playerId", 0, 0, 1, 0
      FROM "Assist" a JOIN matches m ON m.id = a."matchId"
        AND a."teamEntryId" IN (m."homeTeamEntryId", m."awayTeamEntryId")
      UNION ALL
      SELECT p."matchId", p."teamEntryId", p."playerId", 0, 0, 0, p.minutes
      FROM "Penalty" p JOIN matches m ON m.id = p."matchId"
        AND p."teamEntryId" IN (m."homeTeamEntryId", m."awayTeamEntryId")
      WHERE p."playerId" IS NOT NULL AND p.minutes <> 0
    ), calculated AS (
      SELECT "teamEntryId", "playerId", sum(games)::int AS games, sum(goals)::int AS goals,
        sum(assists)::int AS assists, sum(penalties)::int AS "penaltyMinutes"
      FROM events JOIN entries ON entries.id = events."teamEntryId"
      GROUP BY "teamEntryId", "playerId"
    ), stored AS (
      SELECT ps.* FROM "PlayerStatistic" ps JOIN entries ON entries.id = ps."teamEntryId"
    )
  `;
}

export type MatchStatisticEntry = {
  teamEntryId: string; playerId: string; games: number; goals: number; assists: number; penaltyMinutes: number;
};

export function changedMatchPlayerStatistics(before: MatchStatisticEntry[], after: MatchStatisticEntry[]) {
  const key = ({ teamEntryId, playerId }: MatchStatisticEntry) => `${teamEntryId}:${playerId}`;
  const previous = new Map(before.map((row) => [key(row), row]));
  const next = new Map(after.map((row) => [key(row), row]));
  return [...new Set([...previous.keys(), ...next.keys()])].flatMap((id) => {
    const old = previous.get(id);
    const current = next.get(id);
    const { teamEntryId, playerId } = (old ?? current)!;
    const games = (current?.games ?? 0) - (old?.games ?? 0);
    const goals = (current?.goals ?? 0) - (old?.goals ?? 0);
    const assists = (current?.assists ?? 0) - (old?.assists ?? 0);
    const penaltyMinutes = (current?.penaltyMinutes ?? 0) - (old?.penaltyMinutes ?? 0);
    return games || goals || assists || penaltyMinutes ? [{ teamEntryId, playerId, games, goals, assists, penaltyMinutes }] : [];
  });
}

export function matchPlayerStatisticEntriesQuery(divisionId: string, matchId: string) {
  return Prisma.sql`${playerStatisticsSource(divisionId)}
    SELECT "teamEntryId", "playerId", sum(games)::int AS games, sum(goals)::int AS goals,
      sum(assists)::int AS assists, sum(penalties)::int AS "penaltyMinutes"
    FROM events WHERE "matchId" = ${matchId}
    GROUP BY "teamEntryId", "playerId"
  `;
}

export function rebuildPlayerStatisticsQuery(divisionId: string, affected: MatchStatisticEntry[]) {
  return Prisma.sql`${playerStatisticsSource(divisionId)}
    INSERT INTO "PlayerStatistic"
      (id, "teamEntryId", "playerId", games, goals, assists, "penaltyMinutes", "updatedAt")
    SELECT gen_random_uuid()::text, affected."teamEntryId", affected."playerId",
      coalesce(s.games + affected.games, c.games, 0), coalesce(s.goals + affected.goals, c.goals, 0),
      coalesce(s.assists + affected.assists, c.assists, 0),
      coalesce(s."penaltyMinutes" + affected."penaltyMinutes", c."penaltyMinutes", 0), now()
    FROM jsonb_to_recordset(${JSON.stringify(affected)}::jsonb) AS affected(
      "teamEntryId" text, "playerId" text, games int, goals int, assists int, "penaltyMinutes" int
    )
    LEFT JOIN calculated c USING ("teamEntryId", "playerId")
    LEFT JOIN stored s USING ("teamEntryId", "playerId")
    ON CONFLICT ("playerId", "teamEntryId") DO UPDATE
      SET games = excluded.games, goals = excluded.goals, assists = excluded.assists,
        "penaltyMinutes" = excluded."penaltyMinutes", "updatedAt" = excluded."updatedAt"
    RETURNING "teamEntryId", "playerId", games, goals, assists, "penaltyMinutes"
  `;
}

export function previewPlayerStatisticsQuery(divisionId: string) {
  return Prisma.sql`${playerStatisticsSource(divisionId)}
    SELECT coalesce(c."teamEntryId", s."teamEntryId") AS "teamEntryId",
      coalesce(c."playerId", s."playerId") AS "playerId",
      ARRAY(SELECT DISTINCT e."matchId" FROM events e
        WHERE e."teamEntryId" = c."teamEntryId" AND e."playerId" = c."playerId" ORDER BY e."matchId") AS "matchIds",
      jsonb_build_object('games', coalesce(s.games, 0), 'goals', coalesce(s.goals, 0),
        'assists', coalesce(s.assists, 0), 'penaltyMinutes', coalesce(s."penaltyMinutes", 0)) AS before,
      jsonb_build_object('games', coalesce(c.games, 0), 'goals', coalesce(c.goals, 0),
        'assists', coalesce(c.assists, 0), 'penaltyMinutes', coalesce(c."penaltyMinutes", 0)) AS comparison
    FROM calculated c FULL JOIN stored s USING ("teamEntryId", "playerId")
    WHERE (coalesce(c.games, 0), coalesce(c.goals, 0), coalesce(c.assists, 0), coalesce(c."penaltyMinutes", 0))
      IS DISTINCT FROM
      (coalesce(s.games, 0), coalesce(s.goals, 0), coalesce(s.assists, 0), coalesce(s."penaltyMinutes", 0))
    ORDER BY "teamEntryId", "playerId"
  `;
}
