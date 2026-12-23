import "server-only";

import { getHomeDivisionSummary } from "@/lib/home-division-summary";
import { prisma } from "@/lib/prisma";
import { getPublicSiteContext, type PublicSiteContext } from "@/lib/public-site-context";
import { getPublicBroadcasts, getPublicBroadcastFeed } from "@/lib/public-broadcasts";
import { getDivisionGoalieStatistics } from "@/lib/goalie-protocol-statistics";
import { getHomeEditorial } from "@/lib/home-editorial";

type Divisions = PublicSiteContext["divisions"];

async function loadDivisions(divisions: Divisions) {
  const goalies = getDivisionGoalieStatistics(divisions.map(({ id }) => id));
  return Promise.all(divisions.map(async (division) => ({
    ...division,
    ...await getHomeDivisionSummary(division.id, goalies),
  })));
}

// One entry per process, only for time-independent standings and leaders.
// On the primary, a committed write advances snapshot xmax or removes an
// in-progress transaction. Compare the full snapshot, not just its maximum.
let cached: { key: string; data: Awaited<ReturnType<typeof loadDivisions>> } | undefined;

async function snapshotKey(divisions: Divisions) {
  const [row] = await prisma.$queryRaw<{ version: string; boot: string }[]>`
    SELECT pg_current_snapshot()::text AS version, pg_postmaster_start_time()::text AS boot
  `;
  return JSON.stringify([row.boot, row.version, divisions]);
}

async function currentDivisions(divisions: Divisions) {
  const key = await snapshotKey(divisions);
  if (cached?.key === key) return cached.data;
  const data = await loadDivisions(divisions);
  // A concurrent edit may have crossed the individual reads. Never reuse that result.
  if (key === await snapshotKey(divisions)) cached = { key, data };
  return data;
}

export async function getHomeSummary(liveOnly = false, { includeBroadcasts = true } = {}) {
  if (liveOnly) return { ...await getPublicBroadcastFeed(4), serverTime: Date.now() };
  const context = await getPublicSiteContext();
  if (!context) return null;

  const [divisions, broadcasts, editorial] = await Promise.all([
    currentDivisions(context.divisions),
    includeBroadcasts ? getPublicBroadcasts(4) : Promise.resolve([]),
    getHomeEditorial(),
  ]);

  return { context, divisions, broadcasts, ...editorial, broadcastsDeferred: !includeBroadcasts, serverTime: Date.now() };
}
