import type { Prisma } from "@prisma/client";
import type { SeasonRecord } from "./season-integrity-snapshot";
import { goalieStatisticKey, type GoalieProtocolStatistic } from "./domain/match-goalies";

type DivisionLink = { id: string; divisionId: string };
type ArchiveReference = { entityId: string; source: string; legacyId: string };
type Context = { teams: DivisionLink[]; stages: DivisionLink[]; references: ArchiveReference[] };
type MatchEvidence = {
  id: string;
  slug: string | null;
  archiveReference: { source: string; legacyId: string } | null;
  primarySource: null;
};
type Finding = {
  kind: string; subject: string; scope: string[];
  before: Prisma.JsonValue; comparison: Prisma.JsonValue; matches: MatchEvidence[];
};

export type SkaterDifference = {
  teamEntryId: string;
  playerId: string;
  matchIds: string[];
  scope: string[];
  before: Prisma.JsonObject;
  comparison: Prisma.JsonObject;
};

function pointsAndRank(record: SeasonRecord | undefined) {
  return record ? { points: record.value.points ?? null, rank: record.value.rank ?? null } : null;
}

function readWinner(protocol: Prisma.JsonValue | undefined) {
  return protocol && typeof protocol === "object" && !Array.isArray(protocol)
    ? protocol.technicalWinnerTeamEntryId ?? null
    : null;
}

export function inspectSeasonResults(
  records: SeasonRecord[],
  context: Context,
  skaters: SkaterDifference[],
  goalieProtocols: ReadonlyMap<string, GoalieProtocolStatistic> = new Map(),
) {
  const findings: Finding[] = [];
  const matches = records.filter(({ kind }) => kind === "match");
  const byMatch = new Map(matches.map((match) => [match.key, match]));
  const teamDivision = new Map(context.teams.map((team) => [team.id, team.divisionId]));
  const stageDivision = new Map(context.stages.map((stage) => [stage.id, stage.divisionId]));
  const sources = new Map(context.references.map(({ entityId, source, legacyId }) => [entityId, { source, legacyId }]));
  const evidence = (match: SeasonRecord): MatchEvidence => ({
    id: match.key,
    slug: typeof match.value.slug === "string" ? match.value.slug : null,
    archiveReference: sources.get(match.key) ?? null,
    primarySource: null,
  });
  const matchesByTeam = new Map<string, SeasonRecord[]>();
  const matchesByGoalie = new Map<string, SeasonRecord[]>();
  for (const match of matches) {
    const { resultType, status, protocolData, divisionId, homeTeamEntryId, awayTeamEntryId, stageId } = match.value;
    const home = String(homeTeamEntryId);
    const away = String(awayTeamEntryId);
    for (const team of [home, away]) {
      const current = matchesByTeam.get(team) ?? [];
      current.push(match);
      matchesByTeam.set(team, current);
    }
    if (status === "FINAL" && resultType !== "TECHNICAL" && protocolData &&
        typeof protocolData === "object" && !Array.isArray(protocolData) && Array.isArray(protocolData.goalieStints)) {
      const goalieKeys = new Set(protocolData.goalieStints.flatMap((stint) =>
        stint && typeof stint === "object" && !Array.isArray(stint) && typeof stint.teamEntryId === "string" && typeof stint.playerId === "string"
          ? [goalieStatisticKey(stint.teamEntryId, stint.playerId)] : [],
      ));
      for (const key of goalieKeys) {
        const previous = matchesByGoalie.get(key) ?? [];
        previous.push(match);
        matchesByGoalie.set(key, previous);
      }
    }
    const winner = readWinner(protocolData);
    if (resultType === "TECHNICAL" && (status !== "FINAL" || (winner !== home && winner !== away))) {
      findings.push({
        kind: "technical-winner", subject: match.key, scope: match.scope,
        before: winner, comparison: [home, away], matches: [evidence(match)],
      });
    }
    const before = { home: teamDivision.get(home) ?? null, away: teamDivision.get(away) ?? null, stage: stageDivision.get(String(stageId)) ?? null };
    if (home === away || Object.values(before).some((value) => value !== divisionId)) {
      findings.push({ kind: "match-scope", subject: match.key, scope: match.scope,
        before, comparison: { division: divisionId ?? null, distinctTeams: true }, matches: [evidence(match)] });
    }
  }

  const storedStandings = new Map(records.filter(({ kind }) => kind === "stored-standing").map((row) => [row.key, row]));
  for (const row of records.filter(({ kind }) => kind === "table")) {
    const before = pointsAndRank(storedStandings.get(row.key));
    const comparison = pointsAndRank(row);
    if (before?.rank === comparison?.rank && before?.points === comparison?.points) continue;
    findings.push({ kind: "standing", subject: row.key, scope: row.scope, before, comparison,
      matches: (matchesByTeam.get(row.key) ?? []).filter(({ value }) => value.status === "FINAL").map(evidence) });
  }

  for (const { teamEntryId, playerId, before, comparison, matchIds, scope } of skaters) {
    const candidates = matchIds.map((id) => byMatch.get(id)).filter((row): row is SeasonRecord => Boolean(row));
    const teamMatches = matchesByTeam.get(teamEntryId) ?? [];
    findings.push({ kind: "player-statistic", subject: playerId, scope: [...scope, teamEntryId],
      before, comparison, matches: (candidates.length ? candidates : teamMatches.filter(({ value }) => value.status === "FINAL")).map(evidence) });
  }

  const storedPlayers = new Map(records.filter(({ kind }) => kind === "player-statistic")
    .map((row) => [goalieStatisticKey(String(row.value.teamEntryId), row.key), row]));
  for (const [key, totals] of goalieProtocols) {
    const row = storedPlayers.get(key);
    const before = row ? {
      goalieGames: row.value.goalieGames ?? null,
      goalieSeconds: row.value.goalieSeconds ?? null,
      goalieGoalsAgainst: row.value.goalieGoalsAgainst ?? null,
      shotsAgainst: row.value.shotsAgainst ?? null,
    } : null;
    const comparison = {
      goalieGames: totals.games,
      goalieSeconds: totals.seconds,
      goalieGoalsAgainst: totals.goalsAgainst,
      shotsAgainst: totals.shotsAgainst,
    };
    if (JSON.stringify(before) === JSON.stringify(comparison)) continue;
    const candidateMatches = matchesByGoalie.get(key) ?? [];
    const [team, player] = key.split(":");
    const scope = row?.scope ?? [...(candidateMatches[0]?.scope.slice(0, 3) ?? []), team];
    findings.push({ kind: "goalie-statistic", subject: player, scope, before, comparison, matches: candidateMatches.map(evidence) });
  }
  return findings;
}
