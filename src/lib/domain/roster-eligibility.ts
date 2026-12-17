type Period = { startedAt: Date | null; endedAt: Date | null };
export type RosterEligibility = "eligible" | "outside" | "unknown";

export function rosterEligibility(periods: readonly Period[], matchDate: Date | null): RosterEligibility {
  if (!matchDate || !periods.length) return "unknown";
  const covering = periods.filter(({ endedAt }) => !endedAt || matchDate < endedAt);
  if (covering.some(({ startedAt }) => startedAt && startedAt <= matchDate)) return "eligible";
  return covering.some(({ startedAt }) => !startedAt) ? "unknown" : "outside";
}
