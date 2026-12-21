import { randomUUID } from "node:crypto";
import type { Assist, Goal, MatchRoster, Penalty, PenaltyShot, Prisma } from "@prisma/client";
import { parsePenaltyMinutes } from "@/lib/domain/penalty-minutes";

export class EventIdentityConflict extends Error {}

type Saved = {
  id: string;
  goals: Goal[];
  assists: Assist[];
  penalties: Penalty[];
  penaltyShots: PenaltyShot[];
  rosters: MatchRoster[];
};

type Row = { id: string };
type Draft = Record<string, unknown>;

// The editor keeps its temporary key across autosaves. Only a new client key
// may introduce a UUID. A persisted ID must already belong to this match.
function resolve<T extends Row>(
  saved: T[], input: Draft[] | undefined, prefix: string,
  normalize: (draft: Draft, previous?: T) => T,
): T[] {
  if (input === undefined) return saved;
  const remaining = new Map(saved.map(row => [row.id, row]));
  const used = new Set<string>();
  const result: T[] = [];
  const anonymous: Draft[] = [];
  for (const draft of input) {
    const key = draft.id;
    if (key == null || key === "") {
      anonymous.push(draft);
      continue;
    }
    if (typeof key !== "string") throw new EventIdentityConflict();
    const temporary = key.startsWith(prefix + "-") && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key.slice(2));
    const id = temporary ? key.slice(2) : key;
    const previous = remaining.get(id);
    if ((!previous && !temporary) || used.has(id)) throw new EventIdentityConflict();
    used.add(id);
    remaining.delete(id);
    result.push(normalize({ ...draft, id }, previous));
  }

  // Match a whole group of identical rows without choosing which duplicate
  // survived. A partial group cannot identify a deletion or correction.
  const unmatched: Draft[] = [];
  const groups = new Map<string, { rows: T[]; drafts: Draft[] }>();
  for (const draft of anonymous) {
    const rows = [...remaining.values()].filter(row => {
      const next = normalize({ ...draft, id: row.id }, row);
      return (Object.keys(row) as (keyof T)[]).every(key => key === "attemptOrder" || row[key] === next[key]);
    });
    if (!rows.length) {
      unmatched.push(draft);
      continue;
    }
    const key = JSON.stringify(rows.map(row => row.id));
    const group = groups.get(key) ?? { rows, drafts: [] };
    group.drafts.push(draft);
    groups.set(key, group);
  }
  for (const { rows, drafts } of groups.values()) {
    if (drafts.length !== rows.length) throw new EventIdentityConflict();
    // Shootout order is mutable. It never identifies a shooter. Keep a group
    // of identical attempts only if its set of positions is unchanged.
    if (prefix === "b" && rows.length > 1 && rows.some(row =>
      !drafts.some(d => "attemptOrder" in row && row.attemptOrder === d.attemptOrder)))
      throw new EventIdentityConflict();
    for (const row of rows) {
      if (!remaining.delete(row.id)) throw new EventIdentityConflict();
      result.push(rows.length === 1 ? normalize({ ...drafts[0], id: row.id }, row) : row);
    }
  }
  if (remaining.size && unmatched.length && (remaining.size !== 1 || unmatched.length !== 1))
    throw new EventIdentityConflict();
  const previous = remaining.values().next().value;
  for (const draft of unmatched)
    result.push(normalize({ ...draft, id: previous?.id ?? randomUUID() }, previous));
  return result;
}

const seconds = (value: unknown) => value != null && Number.isFinite(Number(value)) ? Number(value) : null;
const text = (value: unknown) => typeof value === "string" ? value : "";

export function protocolEvents(match: Saved, body: {
  goals?: Draft[]; penalties?: Draft[]; shootouts?: Draft[];
}) {
  const linked = (id: string) => match.assists.filter(a => a.goalId === id).sort((a, b) => a.order - b.order);
  const scored = match.goals.map(({ id, teamEntryId, scorerId, situation, period, clockSeconds }) => {
    const passes = linked(id);
    return { id, teamEntryId, scorerId, situation, period, clockSeconds,
      assist1Id: passes[0]?.playerId ?? "", assist2Id: passes[1]?.playerId ?? "",
      penaltyShotOutcome: situation === "PENALTY_SHOT" ? "goal" : "" };
  });
  const missed = match.penaltyShots.filter(s => s.phase === "IN_GAME").map(s => ({
    id: s.id, teamEntryId: s.teamEntryId, scorerId: s.playerId, situation: "PENALTY_SHOT",
    period: s.period, clockSeconds: s.clockSeconds, assist1Id: "", assist2Id: "", penaltyShotOutcome: "miss",
  }));
  const goals = resolve([...scored, ...missed], body.goals, "g", (draft, previous) => {
    const d = { ...previous, ...draft };
    const situation = text(d.situation) || "5X5";
    return { id: text(d.id), teamEntryId: text(d.teamEntryId), scorerId: text(d.scorerId),
      situation, period: Number(d.period) || null, clockSeconds: seconds(d.clockSeconds),
      assist1Id: text(d.assist1Id), assist2Id: text(d.assist2Id),
      penaltyShotOutcome: situation === "PENALTY_SHOT" ? (d.penaltyShotOutcome === "miss" ? "miss" : "goal") : "" };
  });
  const penalties = resolve(match.penalties, body.penalties, "p", (draft, previous) => {
    const d = { ...previous, ...draft };
    return { id: text(d.id), matchId: match.id, teamEntryId: text(d.teamEntryId), playerId: text(d.playerId) || null,
      period: Number(d.period) || null, clockSeconds: seconds(d.clockSeconds), minutes: parsePenaltyMinutes(d.minutes)!,
      reasonCode: text(d.reasonCode) || null, reason: text(d.reason) || null };
  });
  const shootouts = resolve(match.penaltyShots.filter(s => s.phase === "SHOOTOUT"),
    body.shootouts?.map((row, i) => ({ ...row, attemptOrder: i + 1 })), "b", (draft, previous) => {
      const d = { ...previous, ...draft };
      return { id: text(d.id), matchId: match.id, teamEntryId: text(d.teamEntryId), playerId: text(d.playerId),
        goalieId: text(d.goalieId) || null, scored: Boolean(d.scored), phase: "SHOOTOUT",
        attemptOrder: Number(d.attemptOrder), period: previous?.period ?? null, clockSeconds: previous?.clockSeconds ?? null };
    });
  return { goals, penalties, shootouts };
}

function changes<T extends Row>(saved: T[], next: T[]) {
  const remaining = new Map(saved.map(row => [row.id, row]));
  const create: T[] = [], update: T[] = [];
  for (const row of next) {
    const old = remaining.get(row.id);
    if (!old) create.push(row);
    else if ((Object.keys(row) as (keyof T)[]).some(key => row[key] !== old[key])) update.push(row);
    remaining.delete(row.id);
  }
  return { create, update, remove: [...remaining.keys()] };
}

export async function saveProtocolEvents(
  tx: Prisma.TransactionClient, match: Saved, events: ReturnType<typeof protocolEvents>,
  rosterIds: string[], numbers?: Record<string, string>,
) {
  const matchId = match.id;
  const goals: Goal[] = [], assists: Assist[] = [];
  const shots = [...events.shootouts];
  for (const event of events.goals) {
    const { id, teamEntryId, scorerId, period, clockSeconds, situation } = event;
    if (event.penaltyShotOutcome === "miss") {
      const old = match.penaltyShots.find(row => row.id === id);
      shots.push({ id, matchId, teamEntryId, playerId: scorerId, phase: "IN_GAME",
        attemptOrder: old?.attemptOrder ?? 1, goalieId: old?.goalieId ?? null, period, clockSeconds, scored: false });
      continue;
    }
    goals.push({ id, matchId, teamEntryId, scorerId, period, clockSeconds, situation });
    const previous = match.assists.filter(a => a.goalId === id).sort((a, b) => a.order - b.order);
    [event.assist1Id, event.assist2Id].forEach((playerId, index) => {
      if (!playerId) return;
      const old = previous[index];
      assists.push({ id: old?.id ?? randomUUID(), matchId, teamEntryId, goalId: id,
        playerId, order: old?.order ?? (previous[0]?.order ?? index) + 1 });
    });
    // The form only exposes two slots.
    assists.push(...previous.slice(2));
  }
  const rosters = rosterIds.map(rosterEntryId => {
    const old = match.rosters.find(row => row.rosterEntryId === rosterEntryId);
    return { id: old?.id ?? randomUUID(), matchId, rosterEntryId,
      numberOverride: numbers?.[rosterEntryId] === undefined ? old?.numberOverride ?? null : numbers[rosterEntryId] || null };
  });

  // Orphan assists are not part of the editor's representation.
  const goalIds = new Set(match.goals.map(goal => goal.id));
  const assistChanges = changes(match.assists.filter(row => row.goalId !== null && goalIds.has(row.goalId)), assists);
  const goalChanges = changes(match.goals, goals);
  const penaltyChanges = changes(match.penalties, events.penalties);
  const shotChanges = changes(match.penaltyShots.filter(row => ["IN_GAME", "SHOOTOUT"].includes(row.phase)), shots);
  const rosterChanges = changes(match.rosters, rosters);
  const scope = (ids: string[]) => ({ matchId, id: { in: ids } });
  if (assistChanges.remove.length) await tx.assist.deleteMany({ where: scope(assistChanges.remove) });
  if (goalChanges.remove.length) await tx.goal.deleteMany({ where: scope(goalChanges.remove) });
  if (penaltyChanges.remove.length) await tx.penalty.deleteMany({ where: scope(penaltyChanges.remove) });
  if (shotChanges.remove.length) await tx.penaltyShot.deleteMany({ where: scope(shotChanges.remove) });
  if (rosterChanges.remove.length) await tx.matchRoster.deleteMany({ where: scope(rosterChanges.remove) });
  for (const { id, ...data } of goalChanges.update) await tx.goal.update({ where: { id, matchId }, data });
  for (const { id, ...data } of assistChanges.update) await tx.assist.update({ where: { id, matchId }, data });
  for (const { id, ...data } of penaltyChanges.update) await tx.penalty.update({ where: { id, matchId }, data });
  for (const { id, ...data } of shotChanges.update) await tx.penaltyShot.update({ where: { id, matchId }, data });
  for (const { id, ...data } of rosterChanges.update) await tx.matchRoster.update({ where: { id, matchId }, data });
  if (rosterChanges.create.length) await tx.matchRoster.createMany({ data: rosterChanges.create });
  if (goalChanges.create.length) await tx.goal.createMany({ data: goalChanges.create });
  if (assistChanges.create.length) await tx.assist.createMany({ data: assistChanges.create });
  if (penaltyChanges.create.length) await tx.penalty.createMany({ data: penaltyChanges.create });
  if (shotChanges.create.length) await tx.penaltyShot.createMany({ data: shotChanges.create });
}
