import type { Prisma } from "@prisma/client";

export type SeasonRecord = {
  kind: string;
  key: string;
  scope: string[];
  value: Prisma.JsonObject;
};

export type SeasonSnapshot = {
  metadata: { revision: string; capturedAt: string; activeSeason: string };
  records: SeasonRecord[];
};

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}

export function compareSeasonSnapshots(before: SeasonSnapshot, after: SeasonSnapshot) {
  if (before.metadata.activeSeason !== after.metadata.activeSeason)
    throw new Error("Снимки относятся к разным версиям активного сезона.");

  const records = (snapshot: SeasonSnapshot) => {
    const byKey = new Map<string, SeasonRecord>();
    for (const record of snapshot.records) {
      const key = JSON.stringify([record.kind, record.key, record.scope]);
      if (byKey.has(key)) throw new Error(`Повтор записи в снимке: ${key}`);
      byKey.set(key, record);
    }
    return byKey;
  };
  const oldRecords = records(before);
  const newRecords = records(after);
  return [...new Set([...oldRecords.keys(), ...newRecords.keys()])].sort().flatMap((key) => {
    const oldRecord = oldRecords.get(key);
    const newRecord = newRecords.get(key);
    if (stableJson(oldRecord?.value) === stableJson(newRecord?.value)) return [];
    const { kind, key: recordKey, scope } = (oldRecord ?? newRecord)!;
    return [{
      kind,
      key: recordKey,
      scope,
      change: !oldRecord ? "added" : !newRecord ? "removed" : "modified",
      before: oldRecord?.value ?? null,
      after: newRecord?.value ?? null,
    }];
  });
}
