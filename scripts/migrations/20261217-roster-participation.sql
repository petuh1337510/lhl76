BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE "RosterParticipationPeriod" (
  "id" TEXT PRIMARY KEY,
  "rosterEntryId" TEXT NOT NULL REFERENCES "RosterEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "startedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  CONSTRAINT "RosterParticipationPeriod_date_order_check" CHECK (
    ("startedAt" IS NOT NULL OR "endedAt" IS NOT NULL)
    AND ("startedAt" IS NULL OR "endedAt" IS NULL OR "startedAt" <= "endedAt")
  )
);

CREATE INDEX "RosterParticipationPeriod_rosterEntryId_startedAt_idx"
  ON "RosterParticipationPeriod" ("rosterEntryId", "startedAt");

CREATE UNIQUE INDEX "RosterParticipationPeriod_one_open"
  ON "RosterParticipationPeriod" ("rosterEntryId") WHERE "endedAt" IS NULL;
COMMIT;
