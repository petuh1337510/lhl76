type Period = { startedAt: Date | null; endedAt: Date | null };
export type RosterEligibility = "eligible" | "outside" | "unknown";

export function rosterEligibility(periods: readonly Period[], matchDate: Date | null, originalJoinedAt?: Date): RosterEligibility {
  if (!matchDate || !periods.length) return "unknown";
  const covering = periods.filter(({ endedAt }) => !endedAt || matchDate < endedAt);
  if (covering.some(({ startedAt }) => startedAt && startedAt <= matchDate)) return "eligible";
  if (covering.some(({ startedAt }) => !startedAt)) return "unknown";
  const beforeFirstRecordedPeriod = originalJoinedAt && periods.every(({ startedAt }) =>
    startedAt && originalJoinedAt < startedAt && matchDate < startedAt,
  );
  return beforeFirstRecordedPeriod ? "unknown" : "outside";
}
