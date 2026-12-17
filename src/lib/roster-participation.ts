import type { Prisma, RosterEntry, RosterStatus } from "@prisma/client";

type Membership = Pick<RosterEntry, "id" | "status" | "leftAt">;

export async function recordRosterParticipation(
  tx: Prisma.TransactionClient,
  previous: Membership | null,
  rosterEntryId: string,
  status: RosterStatus,
  effectiveAt: Date,
) {
  const active = status !== "INACTIVE";
  if (!previous) {
    await tx.rosterParticipationPeriod.create({
      data: { rosterEntryId, startedAt: effectiveAt, endedAt: active ? null : effectiveAt },
    });
    return;
  }
  if ((previous.status !== "INACTIVE") === active) return;

  if (active) {
    const hasHistory = await tx.rosterParticipationPeriod.findFirst({
      where: { rosterEntryId }, select: { id: true },
    });
    if (!hasHistory && previous.leftAt) {
      await tx.rosterParticipationPeriod.create({ data: { rosterEntryId, endedAt: previous.leftAt } });
    }
    await tx.rosterParticipationPeriod.create({ data: { rosterEntryId, startedAt: effectiveAt } });
    return;
  }

  const closed = await tx.rosterParticipationPeriod.updateMany({
    where: { rosterEntryId, endedAt: null },
    data: { endedAt: effectiveAt },
  });
  if (!closed.count) {
    await tx.rosterParticipationPeriod.create({ data: { rosterEntryId, endedAt: effectiveAt } });
  }
}
