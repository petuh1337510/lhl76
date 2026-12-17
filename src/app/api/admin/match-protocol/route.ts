import { withAdmin } from "@/lib/admin-guard";
import { parsePenaltyMinutes } from "@/lib/domain/penalty-minutes";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  deriveMatchProtocol,
  readManualMatchScore,
  type ProtocolContribution,
} from "@/lib/domain/match-protocol";
import { rebuildDivisionStatistics } from "@/lib/rebuild-division-statistics";
import { changedMatchPlayerStatistics, matchPlayerStatisticEntriesQuery, rebuildPlayerStatisticsQuery, type MatchStatisticEntry } from "@/lib/rebuild-player-statistics";
import { getPlayerSuspensionStates } from "@/lib/player-suspensions";
import { rosterEligibility } from "@/lib/domain/roster-eligibility";
import { syncPlayoff, PlayoffConflict } from '@/lib/playoff-service';
import { matchClockResolver, matchClockVersion } from "@/lib/domain/match-clock";
import { currentSession } from "@/lib/auth";
import { nextEditVersion } from "@/lib/edit-version";
import { matchRevisionEntity, matchRevisionId, matchRevisionResponse, readArchivedMatchResult, readMatchRevisionSnapshot } from "@/lib/match-protocol-revision";

async function handleGET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("slug");
  if (!slug)
    return NextResponse.json({ error: "Не указан матч" }, { status: 400 });
  if (request.nextUrl.searchParams.get("history") === "1") {
    const match = await prisma.match.findUnique({ where: { slug }, select: { id: true } });
    if (!match) return NextResponse.json({ error: "Матч не найден" }, { status: 404 });
    const cursor = request.nextUrl.searchParams.get("cursor");
    const scope = { entityType: matchRevisionEntity, entityId: match.id };
    if (cursor && !await prisma.auditLog.findFirst({ where: { ...scope, id: cursor }, select: { id: true } }))
      return NextResponse.json({ error: "Версия протокола не найдена" }, { status: 404 });
    const revisions = await prisma.auditLog.findMany({
      where: scope,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: 31,
      select: { id: true, userId: true, createdAt: true, before: true, after: true },
    });
    return NextResponse.json({ revisions: revisions.slice(0, 30), nextCursor: revisions.length > 30 ? revisions[29].id : null });
  }
  const rosterVisibility = {
    OR: [
      { player: { deletedAt: null } },
      { matchRosters: { some: { match: { slug } } } },
    ],
  };
  const match = await prisma.match.findUnique({
    where: { slug },
    include: {
      division: { include: { competition: { include: { season: true } } } },
      venue: true,
      homeTeamEntry: {
        include: {
          team: true,
          roster: {
            where: rosterVisibility,
            include: {
              player: true,
              participationPeriods: { select: { startedAt: true, endedAt: true } },
              suspensions: { where: { status: "ACTIVE" }, orderBy: { createdAt: "desc" } },
            },
          },
        },
      },
      awayTeamEntry: {
        include: {
          team: true,
          roster: {
            where: rosterVisibility,
            include: {
              player: true,
              participationPeriods: { select: { startedAt: true, endedAt: true } },
              suspensions: { where: { status: "ACTIVE" }, orderBy: { createdAt: "desc" } },
            },
          },
        },
      },
      rosters: { include: { rosterEntry: { include: { player: true } } } },
      legacyEvents: {
        where: { eventType: { in: ["Гол", "Штраф"] } },
        select: { teamEntryId: true, playerId: true, eventType: true, minute: true },
      },
      goals: {
        include: {
          scorer: true,
          assists: { include: { player: true }, orderBy: { order: "asc" } },
        },
        orderBy: [{ period: "asc" }, { clockSeconds: "asc" }],
      },
      penalties: {
        include: { player: true },
        orderBy: [{ period: "asc" }, { clockSeconds: "asc" }],
      },
      penaltyShots: {
        include: { player: true, goalie: true },
        orderBy: { attemptOrder: "asc" },
      },
    },
  });
  if (!match)
    return NextResponse.json({ error: "Матч не найден" }, { status: 404 });
  const playerIds = [...new Set([...match.homeTeamEntry.roster, ...match.awayTeamEntry.roster].map((entry) => entry.playerId))];
  const suspensionsByPlayer = await getPlayerSuspensionStates(playerIds, match.startsAt || new Date(), match.id, prisma, Boolean(match.startsAt));
  const savedRosterIds = new Set(match.rosters.map((row) => row.rosterEntryId));
  const matchRosterChoices = (team: typeof match.homeTeamEntry) => team.roster.flatMap(({ participationPeriods, ...entry }) => {
    const eligibility = team.divisionId === match.divisionId
      ? rosterEligibility(participationPeriods, match.startsAt, entry.joinedAt) : "outside";
    if (!savedRosterIds.has(entry.id) && entry.status === "INACTIVE" && eligibility === "outside") return [];
    return [{
      ...entry, eligibility,
      suspensions: (suspensionsByPlayer.get(entry.playerId) || []).map((suspension) => ({ ...suspension, endsAt: null })),
    }];
  });
  const { legacyEvents, ...data } = match;
  const matchSeconds = matchClockResolver(match.protocolData, legacyEvents);
  return NextResponse.json({
    ...data,
    goals: match.goals.map(goal => ({ ...goal, clockSeconds: matchSeconds(goal.clockSeconds, goal.teamEntryId, goal.scorerId, "Гол") })),
    penalties: match.penalties.map(penalty => ({ ...penalty, clockSeconds: matchSeconds(penalty.clockSeconds, penalty.teamEntryId, penalty.playerId, "Штраф") })),
    homeTeamEntry: { ...match.homeTeamEntry, roster: matchRosterChoices(match.homeTeamEntry) },
    awayTeamEntry: { ...match.awayTeamEntry, roster: matchRosterChoices(match.awayTeamEntry) },
  });
}

class RosterEligibilityError extends Error {}

function readContributions(value: unknown): ProtocolContribution[] {
  return Array.isArray(value) ? value : [];
}

async function handlePUT(request: NextRequest) {
  let body = await request.json();
  if(typeof body.expectedUpdatedAt!=='string'||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))return NextResponse.json({error:'Обновите протокол перед сохранением: отсутствует версия данных.'},{status:409});
  if (!body.matchId)
    return NextResponse.json({ error: "Не указан матч" }, { status: 400 });
  const match = await prisma.match.findUnique({
    where: { id: body.matchId },
    select: {
      id: true,
      divisionId: true,
      homeTeamEntryId: true,
      awayTeamEntryId: true,
      protocolData: true,
      status: true,
      resultType: true,
      startsAt: true,
      updatedAt: true,
      isPlayoff: true,
      playoffSeriesId: true,
    },
  });
  if (!match)
    return NextResponse.json({ error: "Матч не найден" }, { status: 404 });
  const editReason = typeof body.editReason === "string" ? body.editReason.trim() : "";
  if (body.editReason !== undefined && (typeof body.editReason !== "string" || editReason.length > 1000))
    return NextResponse.json({ error: "Причина изменения должна содержать до 1000 символов." }, { status: 400 });
  const actor = await currentSession();
  if (!actor) return NextResponse.json({ error: "Требуется вход в систему" }, { status: 401 });
  const revisionId = matchRevisionId(actor.userId, body);
  const readPreviousSave = async (tx: Prisma.TransactionClient) => {
    const saved = await tx.auditLog.findUnique({ where: { id: revisionId }, select: { after: true } });
    return matchRevisionResponse(saved?.after ?? null);
  };
  if (match.updatedAt.toISOString() !== body.expectedUpdatedAt) {
    const previous = await readPreviousSave(prisma);
    return previous
      ? NextResponse.json(previous)
      : NextResponse.json({ error: "Протокол уже изменён другим редактором. Обновите страницу и проверьте изменения." }, { status: 409 });
  }
  const wasTechnical = match.resultType === "TECHNICAL";
  const resultType = body.resultType === "TECHNICAL" ? "TECHNICAL" : "NORMAL";
  const isTechnical = resultType === "TECHNICAL";
  if ((isTechnical || wasTechnical) && body.confirmResultChange !== true)
    return NextResponse.json({ error: "Подтвердите изменение технического результата." }, { status: 400 });
  if ((match.status === "FINAL" || isTechnical || wasTechnical) && !editReason)
    return NextResponse.json({ error: "Укажите причину изменения завершённого матча." }, { status: 400 });
  const oldDecision = wasTechnical && !isTechnical ? await prisma.auditLog.findFirst({
    where: { entityType: matchRevisionEntity, entityId: match.id, action: "TECHNICAL_RESULT" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { before: true },
  }) : null;
  const archived = readArchivedMatchResult(oldDecision?.before ?? null);
  const keepEvents = isTechnical || archived !== null;
  if (keepEvents) {
    body = {
      ...body,
      status: archived?.status ?? body.status,
      rosterEntryIds: [], goals: [], penalties: [], shootouts: [],
      protocolData: isTechnical ? { technicalWinnerTeamEntryId: body.protocolData?.technicalWinnerTeamEntryId } : {},
    };
  }
  const allowedStatuses = new Set([
    "SCHEDULED",
    "LIVE",
    "FINAL",
    "POSTPONED",
    "CANCELLED",
  ]);
  if (!allowedStatuses.has(body.status || "SCHEDULED"))
    return NextResponse.json({ error: "Некорректный статус матча" }, { status: 400 });
  const allowedTeams = new Set([match.homeTeamEntryId, match.awayTeamEntryId]);
  const previousProtocol =
    match.protocolData && typeof match.protocolData === "object"
      ? (match.protocolData as Record<string, unknown>)
      : {};
  const submittedManualScore = body.protocolData?.manualScore;
  const manualScore = !keepEvents && body.status === "FINAL"
    ? readManualMatchScore(submittedManualScore === undefined && !wasTechnical ? previousProtocol.manualScore : submittedManualScore)
    : null;
  if (wasTechnical && !isTechnical && !archived && !manualScore)
    return NextResponse.json({ error: "Архивной версии нет. Сверьте первичный протокол и укажите подтверждённый итоговый счёт." }, { status: 400 });
  if (submittedManualScore != null && !manualScore)
    return NextResponse.json({ error: "Для завершённого матча укажите целый счёт от 0 до 999." }, { status: 400 });
  if (manualScore && match.isPlayoff && manualScore.home === manualScore.away)
    return NextResponse.json({ error: "Укажите итоговый счёт с победителем матча плей-офф." }, { status: 400 });
  if (resultType === "TECHNICAL" && body.status !== "FINAL")
    return NextResponse.json(
      { error: "Технический результат возможен только у завершённого матча" },
      { status: 400 },
    );
  const technicalWinnerTeamEntryId = body.protocolData?.technicalWinnerTeamEntryId;
  if (
    resultType === "TECHNICAL" &&
    !allowedTeams.has(technicalWinnerTeamEntryId)
  )
    return NextResponse.json(
      { error: "Для технического результата выберите победителя" },
      { status: 400 },
    );
  if (
    (body.goals || []).some(
      (goal: any) => !allowedTeams.has(goal.teamEntryId),
    ) ||
    (body.penalties || []).some(
      (penalty: any) => !allowedTeams.has(penalty.teamEntryId),
    ) ||
    (body.shootouts || []).some(
      (shot: any) => !allowedTeams.has(shot.teamEntryId),
    )
  )
    return NextResponse.json(
      { error: "Событие относится к посторонней команде" },
      { status: 400 },
    );
  const requestedRosterIds = [...new Set<string>(body.rosterEntryIds || [])];
  const validRosterEntries = requestedRosterIds.length
    ? await prisma.rosterEntry.findMany({
        where: {
          id: { in: requestedRosterIds },
          teamEntryId: { in: [match.homeTeamEntryId, match.awayTeamEntryId] },
        },
        select: {
          id: true,
          playerId: true,
          teamEntryId: true,
          matchRosters: { where: { matchId: match.id }, select: { id: true }, take: 1 },
        },
      })
    : [];
  if (validRosterEntries.length !== requestedRosterIds.length)
    return NextResponse.json(
      { error: "В составе найден игрок посторонней команды" },
      { status: 400 },
    );
  const newRosterEntries = validRosterEntries.filter((entry) => !entry.matchRosters.length);
  const selectedPlayers = new Map<string, Set<string>>([
    [match.homeTeamEntryId, new Set<string>()],
    [match.awayTeamEntryId, new Set<string>()],
  ]);
  for (const roster of validRosterEntries)
    selectedPlayers.get(roster.teamEntryId)?.add(roster.playerId);
  const belongsToSelectedTeam = (playerId: string | undefined, teamEntryId: string) =>
    !playerId || selectedPlayers.get(teamEntryId)?.has(playerId) === true;
  for (const goal of body.goals || []) {
    if (!goal.scorerId)
      return NextResponse.json(
        { error: "Для каждого гола необходимо выбрать автора" },
        { status: 400 },
      );
    if (
      !belongsToSelectedTeam(goal.scorerId, goal.teamEntryId) ||
      !belongsToSelectedTeam(goal.assist1Id, goal.teamEntryId) ||
      !belongsToSelectedTeam(goal.assist2Id, goal.teamEntryId)
    )
      return NextResponse.json(
        { error: "Автор гола и ассистенты должны быть выбраны в составе своей команды" },
        { status: 400 },
      );
    const assistants = [goal.assist1Id, goal.assist2Id].filter(Boolean);
    if (
      assistants.includes(goal.scorerId) ||
      new Set(assistants).size !== assistants.length
    )
      return NextResponse.json(
        { error: "Автор гола и ассистенты должны быть разными игроками" },
        { status: 400 },
      );
  }
  for (const penalty of body.penalties || []) {
    if (parsePenaltyMinutes(penalty.minutes) === null)
      return NextResponse.json({ error: "Укажите целое количество штрафных минут или ШБ" }, { status: 400 });
    if (!belongsToSelectedTeam(penalty.playerId, penalty.teamEntryId))
      return NextResponse.json(
        { error: "Удалённый игрок должен быть выбран в составе своей команды" },
        { status: 400 },
      );
  }
  for (const shot of body.shootouts || []) {
    const opponentTeamEntryId =
      shot.teamEntryId === match.homeTeamEntryId
        ? match.awayTeamEntryId
        : match.homeTeamEntryId;
    if (!shot.playerId)
      return NextResponse.json(
        { error: "Для каждого буллита необходимо выбрать игрока" },
        { status: 400 },
      );
    if (
      !belongsToSelectedTeam(shot.playerId, shot.teamEntryId) ||
      !belongsToSelectedTeam(shot.goalieId, opponentTeamEntryId)
    )
      return NextResponse.json(
        { error: "Участники буллита должны быть выбраны в составах своих команд" },
        { status: 400 },
      );
  }
  for (const stint of body.protocolData?.goalieStints || [])
    if (
      stint.playerId &&
      (!allowedTeams.has(stint.teamEntryId) ||
        !belongsToSelectedTeam(stint.playerId, stint.teamEntryId))
    )
      return NextResponse.json(
        { error: "Вратарь должен быть выбран в составе своей команды" },
        { status: 400 },
      );

  const derived = deriveMatchProtocol({
    homeTeamEntryId: match.homeTeamEntryId,
    awayTeamEntryId: match.awayTeamEntryId,
    goals: body.goals || [],
    penalties: body.penalties || [],
    roster: validRosterEntries,
    goalieStints: body.protocolData?.goalieStints || [],
    shots: body.protocolData?.shots,
    status: body.status,
    manualScore,
  });
  const newContributions = archived
    ? readContributions(archived.protocolData?.statContributions)
    : isTechnical || ["SCHEDULED", "POSTPONED", "CANCELLED"].includes(body.status)
      ? [] : derived.contributions;
  const persistedGoals = resultType === "TECHNICAL" ? [] : body.goals || [];
  const persistedPenalties = resultType === "TECHNICAL" ? [] : body.penalties || [];
  const persistedShootouts = resultType === "TECHNICAL" ? [] : body.shootouts || [];
  let finalHomeScore = archived?.homeScore ?? (isTechnical ? 0 : derived.homeScore);
  let finalAwayScore = archived?.awayScore ?? (isTechnical ? 0 : derived.awayScore);
  // The deciding shootout goal affects the match/series result, not player goal totals.
  if(!archived && !manualScore && match.isPlayoff && resultType !== 'TECHNICAL' && body.status === 'FINAL' && finalHomeScore === finalAwayScore){
    const homeShots=persistedShootouts.filter((s:any)=>s.teamEntryId===match.homeTeamEntryId&&s.scored).length;
    const awayShots=persistedShootouts.filter((s:any)=>s.teamEntryId===match.awayTeamEntryId&&s.scored).length;
    if(homeShots>awayShots)finalHomeScore++;else if(awayShots>homeShots)finalAwayScore++;
  }
  const finalPeriodScores = archived
    ? archived.periodScores ?? null
    : isTechnical
      ? [
          { home: 0, away: 0 },
          { home: 0, away: 0 },
          { home: 0, away: 0 },
        ]
      : derived.periodScores;
  const previousContributions = wasTechnical ? [] : readContributions(previousProtocol.statContributions);
  const response = await prisma.$transaction(async (tx) => {
    // Serialize recalculation within the division, then atomically claim the
    // exact version the editor loaded. A stale submission changes nothing.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${match.divisionId}))`;
    const saved = await readPreviousSave(tx);
    if (saved) return saved;
    const updatedAt = nextEditVersion(match.updatedAt);
    const claimed=await tx.match.updateMany({where:{id:match.id,updatedAt:match.updatedAt},data:{updatedAt}});
    if(claimed.count!==1){const conflict=new Error('Concurrent protocol edit');conflict.name='WriteConflict';throw conflict;}
    const before = editReason ? await readMatchRevisionSnapshot(tx, match.id, match.updatedAt) : null;
    let unknownEligibility = 0;
    const newPlayerIds = [...new Set(newRosterEntries.map((row) => row.playerId))];
    if (newRosterEntries.length) {
      const expectedTeams = [...new Set(newRosterEntries.map((entry) => entry.teamEntryId))];
      const scopedTeams = await tx.teamEntry.findMany({
        where: { id: { in: expectedTeams }, divisionId: match.divisionId }, select: { id: true },
      });
      if (expectedTeams.some((id) => !scopedTeams.some((team) => team.id === id)))
        throw new RosterEligibilityError("Новый игрок должен быть заявлен за команду в дивизионе матча.");
      if (match.startsAt) {
        const ids = newRosterEntries.map((entry) => entry.id);
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "RosterEntry" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE
        `;
        if (locked.length !== ids.length) throw new RosterEligibilityError("Заявка игрока изменилась. Обновите протокол.");
        const entries = await tx.rosterEntry.findMany({
          where: { id: { in: ids } },
          select: { joinedAt: true, player: { select: { firstName: true, lastName: true } }, participationPeriods: true },
        });
        for (const entry of entries) {
          const eligibility = rosterEligibility(entry.participationPeriods, match.startsAt, entry.joinedAt);
          if (eligibility === "outside")
            throw new RosterEligibilityError(`${entry.player.lastName} ${entry.player.firstName} не числился в этой заявке на дату матча.`);
          if (eligibility === "unknown") unknownEligibility++;
        }
      } else {
        unknownEligibility = newRosterEntries.length;
      }
    }
    if (newPlayerIds.length) {
      const activePlayers = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Player"
        WHERE id IN (${Prisma.join(newPlayerIds)}) AND "deletedAt" IS NULL
        ORDER BY id FOR SHARE
      `;
      const suspensions = await getPlayerSuspensionStates(newPlayerIds, match.startsAt ?? new Date(), match.id, tx, Boolean(match.startsAt));
      if (suspensions.size) throw new RosterEligibilityError("Дисквалифицированный игрок не может быть включён в состав матча.");
      if (activePlayers.length !== newPlayerIds.length) {
        const conflict = new Error("A player was deleted before saving the match roster");
        conflict.name = "WriteConflict";
        throw conflict;
      }
    }
    const matchStatisticEntries = matchPlayerStatisticEntriesQuery(match.divisionId, match.id);
    const previousEntries = !wasTechnical && (match.status === "LIVE" || match.status === "FINAL")
      ? await tx.$queryRaw<MatchStatisticEntry[]>(matchStatisticEntries) : [];
    if (!keepEvents) {
      await tx.assist.deleteMany({ where: { matchId: body.matchId } });
      await tx.goal.deleteMany({ where: { matchId: body.matchId } });
      await tx.penalty.deleteMany({ where: { matchId: body.matchId } });
      await tx.penaltyShot.deleteMany({ where: { matchId: body.matchId } });
      await tx.matchRoster.deleteMany({ where: { matchId: body.matchId } });
      if (requestedRosterIds.length)
        await tx.matchRoster.createMany({
          data: requestedRosterIds.map((rosterEntryId) => ({
            matchId: body.matchId,
            rosterEntryId,
            numberOverride: body.numberOverrides?.[rosterEntryId] || null,
          })),
        });
      for (const goal of persistedGoals) {
        if (
          goal.situation === "PENALTY_SHOT" &&
          goal.penaltyShotOutcome === "miss"
        ) {
          await tx.penaltyShot.create({
            data: {
              matchId: body.matchId,
              teamEntryId: goal.teamEntryId,
              playerId: goal.scorerId,
              phase: "IN_GAME",
              attemptOrder: Number(goal.attemptOrder) || 1,
              period: Number(goal.period) || null,
              clockSeconds: goal.clockSeconds != null && Number.isFinite(Number(goal.clockSeconds))
                ? Number(goal.clockSeconds)
                : null,
              scored: false,
            },
          });
          continue;
        }
        const created = await tx.goal.create({
          data: {
            matchId: body.matchId,
            teamEntryId: goal.teamEntryId,
            scorerId: goal.scorerId,
            period: Number(goal.period) || null,
            clockSeconds: goal.clockSeconds != null && Number.isFinite(Number(goal.clockSeconds))
              ? Number(goal.clockSeconds)
              : null,
            situation: goal.situation || "5X5",
          },
        });
        const assistants = [goal.assist1Id, goal.assist2Id].filter(Boolean);
        if (assistants.length)
          await tx.assist.createMany({
            data: assistants.map((playerId: string, index: number) => ({
              goalId: created.id,
              matchId: body.matchId,
              teamEntryId: goal.teamEntryId,
              playerId,
              order: index + 1,
            })),
          });
      }
      if (persistedShootouts.length)
        await tx.penaltyShot.createMany({
          data: persistedShootouts.map((shot: any, index: number) => ({
            matchId: body.matchId,
            teamEntryId: shot.teamEntryId,
            playerId: shot.playerId,
            goalieId: shot.goalieId || null,
            phase: "SHOOTOUT",
            attemptOrder: index + 1,
            period: null,
            clockSeconds: null,
            scored: Boolean(shot.scored),
          })),
        });
      if (persistedPenalties.length)
        await tx.penalty.createMany({
          data: persistedPenalties.map((penalty: any) => ({
            matchId: body.matchId,
            teamEntryId: penalty.teamEntryId,
            playerId: penalty.playerId || null,
            period: Number(penalty.period) || null,
            clockSeconds: penalty.clockSeconds != null && Number.isFinite(Number(penalty.clockSeconds))
              ? Number(penalty.clockSeconds)
              : null,
            minutes: parsePenaltyMinutes(penalty.minutes)!,
            reasonCode: penalty.reasonCode || null,
            reason: penalty.reason || null,
          })),
        });
    }
    const previousMap = new Map(
      previousContributions.map((row) => [
        `${row.playerId}:${row.teamEntryId}`,
        row,
      ]),
    );
    const nextMap = new Map(
      newContributions.map((row) => [`${row.playerId}:${row.teamEntryId}`, row]),
    );
    for (const key of new Set([...previousMap.keys(), ...nextMap.keys()])) {
      const previous = previousMap.get(key);
      const next = nextMap.get(key);
      const goalieFields = {
        goalieGames: (next?.goalieGames ?? 0) - (previous?.goalieGames ?? 0),
        goalieSeconds: (next?.goalieSeconds ?? 0) - (previous?.goalieSeconds ?? 0),
        shotsAgainst: (next?.shotsAgainst ?? 0) - (previous?.shotsAgainst ?? 0),
        goalieGoalsAgainst: (next?.goalieGoalsAgainst ?? 0) - (previous?.goalieGoalsAgainst ?? 0),
      };
      if (Object.values(goalieFields).every((delta) => delta === 0)) continue;
      const playerId = next?.playerId || previous!.playerId;
      const teamEntryId = next?.teamEntryId || previous!.teamEntryId;
      const existing = await tx.playerStatistic.findUnique({
        where: { playerId_teamEntryId: { playerId, teamEntryId } },
      });
      if (existing) {
        await tx.playerStatistic.update({
          where: { id: existing.id },
          data: {
            goalieGames: { increment: goalieFields.goalieGames },
            goalieSeconds: { increment: goalieFields.goalieSeconds },
            shotsAgainst: { increment: goalieFields.shotsAgainst },
            goalieGoalsAgainst: { increment: goalieFields.goalieGoalsAgainst },
          },
        });
      } else if (next) {
        const { goalieGames, goalieSeconds, shotsAgainst, goalieGoalsAgainst } = next;
        await tx.playerStatistic.create({
          data: { playerId, teamEntryId, goalieGames, goalieSeconds, shotsAgainst, goalieGoalsAgainst },
        });
      }
    }
    const savedMatch = await tx.match.update({
      where: { id: body.matchId },
      select: { updatedAt: true },
      data: {
        updatedAt,
        status: body.status || "SCHEDULED",
        resultType,
        homeScore: finalHomeScore,
        awayScore: finalAwayScore,
        periodScores: finalPeriodScores ?? Prisma.DbNull,
        protocolData: archived
          ? archived.protocolData ?? Prisma.DbNull
          : isTechnical
            ? { ...previousProtocol, technicalWinnerTeamEntryId }
            : { ...(body.protocolData || {}), manualScore, eventClockVersion: matchClockVersion, statContributions: newContributions },
        resultNote: archived ? archived.resultNote : body.resultNote || null,
      },
    });
    const currentEntries = !isTechnical && (body.status === "LIVE" || body.status === "FINAL")
      ? await tx.$queryRaw<MatchStatisticEntry[]>(matchStatisticEntries) : [];
    const affectedEntries = changedMatchPlayerStatistics(previousEntries, currentEntries);
    if (affectedEntries.length) {
      const updated = await tx.$queryRaw<MatchStatisticEntry[]>(rebuildPlayerStatisticsQuery(match.divisionId, affectedEntries));
      if (updated.some((row) => [row.games, row.goals, row.assists, row.penaltyMinutes].some((value) => value < 0)))
        throw new PlayoffConflict("Итоги игрока расходятся с исходным протоколом. Сверьте статистику перед исправлением матча.");
    }
    await rebuildDivisionStatistics(tx, match.divisionId, [match.homeTeamEntryId, match.awayTeamEntryId]);
    if (match.isPlayoff && body.status === 'FINAL' && resultType !== 'TECHNICAL' && finalHomeScore === finalAwayScore)
      throw new PlayoffConflict('В завершённом матче плей-офф не может быть ничьей. Укажите решающий результат.');
    if (match.playoffSeriesId) {
      const series = await tx.playoffSeries.findUniqueOrThrow({where:{id:match.playoffSeriesId},include:{round:true}});
      await syncPlayoff(tx, series.round.playoffId);
    }
    const response = {
      ok: true,
      updatedAt: savedMatch.updatedAt.toISOString(),
      status: body.status || "SCHEDULED",
      resultType,
      score: { home: finalHomeScore, away: finalAwayScore },
      periodScores: finalPeriodScores,
      eligibilityWarning: unknownEligibility ? `Даты заявок требуют сверки. Новых участников с неопределённой датой: ${unknownEligibility}.` : null,
      recalculated: { playerStatistics: true, teamStatistics: true, standings: true },
    };
    if (before) {
      const after = await readMatchRevisionSnapshot(tx, match.id, savedMatch.updatedAt);
      await tx.auditLog.create({
        data: {
          id: revisionId, entityType: matchRevisionEntity, entityId: match.id,
          action: isTechnical && !wasTechnical ? "TECHNICAL_RESULT" : !isTechnical && wasTechnical ? "RESTORE_RESULT" : "EDIT",
          userId: actor.userId, before,
          after: { editor: actor.name, reason: editReason, snapshot: after, response },
        },
      });
    } else {
      await tx.auditLog.create({ data: {
        id: revisionId, entityType: "MATCH_PROTOCOL_SAVE", entityId: match.id,
        userId: actor.userId, action: "PUT", after: { response },
      } });
    }
    return response;
  }).catch((error: unknown) => {
    if (error instanceof RosterEligibilityError) return error;
    throw error;
  });
  if (response instanceof RosterEligibilityError) return NextResponse.json({ error: response.message }, { status: 400 });
  return NextResponse.json(response);
}

export const GET = withAdmin(handleGET);
export const PUT = withAdmin(handlePUT, { audit: false });
