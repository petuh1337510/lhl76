import { createHash } from "node:crypto";
import { MatchStatus, type Prisma } from "@prisma/client";

export const matchRevisionEntity = "MATCH_PROTOCOL_REVISION";

export function matchRevisionId(userId: string, request: unknown) {
  return `match-revision:${createHash("sha256").update(JSON.stringify([userId, request])).digest("hex")}`;
}

export async function readMatchRevisionSnapshot(tx: Prisma.TransactionClient, id: string, updatedAt: Date) {
  const match = await tx.match.findUniqueOrThrow({
    where: { id },
    select: {
      status: true, resultType: true, homeScore: true, awayScore: true, periodScores: true,
      protocolData: true, resultNote: true,
      rosters: { orderBy: { rosterEntryId: "asc" }, select: { rosterEntryId: true, numberOverride: true } },
      goals: { orderBy: [{ period: "asc" }, { clockSeconds: "asc" }, { id: "asc" }] },
      assists: { orderBy: [{ goalId: "asc" }, { order: "asc" }, { id: "asc" }] },
      penalties: { orderBy: [{ period: "asc" }, { clockSeconds: "asc" }, { id: "asc" }] },
      penaltyShots: { orderBy: [{ phase: "asc" }, { attemptOrder: "asc" }, { id: "asc" }] },
      legacyEvents: { orderBy: { id: "asc" } },
    },
  });
  return JSON.parse(JSON.stringify({ ...match, updatedAt })) as Prisma.InputJsonObject;
}

export function readArchivedMatchResult(before: Prisma.JsonValue | null) {
  if (!before || typeof before !== "object" || Array.isArray(before)) return null;
  const { status, homeScore, awayScore, periodScores, resultNote, protocolData } = before;
  if (!Object.values(MatchStatus).includes(status as MatchStatus) ||
      typeof homeScore !== "number" || typeof awayScore !== "number") return null;
  return { status: status as MatchStatus, homeScore, awayScore, periodScores,
    resultNote: typeof resultNote === "string" ? resultNote : null,
    protocolData: protocolData && typeof protocolData === "object" && !Array.isArray(protocolData) ? protocolData : null };
}

export function matchRevisionResponse(after: Prisma.JsonValue | null) {
  return after && typeof after === "object" && !Array.isArray(after) ? after.response ?? null : null;
}
