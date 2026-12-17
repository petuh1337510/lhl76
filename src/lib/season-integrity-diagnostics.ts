import type { Prisma } from "@prisma/client";
import type { SeasonRecord } from "./season-integrity-snapshot";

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

export function inspectSeasonResults(records: SeasonRecord[], context: Context, skaters: SkaterDifference[]) {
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
  for (const match of matches) {
    const { resultType, status, protocolData, divisionId, homeTeamEntryId, awayTeamEntryId, stageId } = match.value;
    const home = String(homeTeamEntryId);
    const away = String(awayTeamEntryId);
    for (const team of [home, away]) {
      const current = matchesByTeam.get(team) ?? [];
      current.push(match);
      matchesByTeam.set(team, current);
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

  for (const { teamEntryId, playerId, before, comparison, matchIds } of skaters) {
    const candidates = matchIds.map((id) => byMatch.get(id)).filter((row): row is SeasonRecord => Boolean(row));
    const teamMatches = matchesByTeam.get(teamEntryId) ?? [];
    const scope = (candidates[0] ?? teamMatches[0])?.scope.slice(0, 3) ?? [];
    findings.push({ kind: "player-statistic", subject: playerId, scope: [...scope, teamEntryId],
      before, comparison, matches: (candidates.length ? candidates : teamMatches.filter(({ value }) => value.status === "FINAL")).map(evidence) });
  }

  const publishedPlayers = new Map(records.filter(({ kind }) => kind === "public-player-statistic").map((row) => [row.key, row]));
  for (const stored of records.filter(({ kind }) => kind === "player-statistic")) {
    const team = String(stored.value.teamEntryId);
    const published = publishedPlayers.get(`${team}-${stored.key}`);
    if (!published?.value.isGoalkeeper) continue;
    const before = {
      goalieGames: stored.value.goalieGames ?? null,
      goalieMinutes: Math.floor(Number(stored.value.goalieSeconds) / 60),
      goalieGoalsAgainst: stored.value.goalieGoalsAgainst ?? null,
      shotsAgainst: stored.value.shotsAgainst ?? null,
    };
    const comparison = {
      goalieGames: published.value.goalieGames ?? null,
      goalieMinutes: published.value.goalieMinutes ?? null,
      goalieGoalsAgainst: published.value.goalieGoalsAgainst ?? null,
      shotsAgainst: published.value.shotsAgainst ?? null,
    };
    if (JSON.stringify(before) === JSON.stringify(comparison)) continue;
    const teamMatches = (matchesByTeam.get(team) ?? []).filter(({ value }) => value.status === "FINAL" && value.resultType !== "TECHNICAL");
    findings.push({ kind: "goalie-statistic", subject: stored.key, scope: stored.scope, before, comparison, matches: teamMatches.map(evidence) });
  }
  return findings;
}
