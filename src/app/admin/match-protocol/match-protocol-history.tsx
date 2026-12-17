"use client";

import { useState } from "react";

type Version = {
  status?: string;
  homeScore?: number;
  awayScore?: number;
  goals?: unknown[];
  penalties?: unknown[];
  updatedAt?: string;
};

type Revision = {
  id: string;
  createdAt: string;
  before: Version;
  after: { editor: string; reason: string; snapshot: Version };
};

const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow",
});

function score(version: Version) {
  return `${version.homeScore ?? "—"}:${version.awayScore ?? "—"}`;
}

export function MatchProtocolHistory({ slug }: { slug: string }) {
  const [history, setHistory] = useState<Revision[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);

  async function load(nextCursor?: string) {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ slug, history: "1" });
      if (nextCursor) query.set("cursor", nextCursor);
      const response = await fetch(`/api/admin/match-protocol?${query}`, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json() as { revisions: Revision[]; nextCursor: string | null };
      setHistory((previous) => nextCursor ? [...(previous ?? []), ...data.revisions] : data.revisions);
      setCursor(data.nextCursor);
    } catch {
      setError("Не удалось загрузить историю протокола.");
    } finally {
      setLoading(false);
    }
  }

  return <details onToggle={(event) => {
    if (event.currentTarget.open && history === null && !loading) void load();
  }}>
    <summary>История правок протокола</summary>
    {loading && <p role="status">Загружаем историю…</p>}
    {error && <p role="alert">{error}</p>}
    {history?.length === 0 && <p>Сохранённых правок пока нет.</p>}
    {history?.map(({ id, createdAt, before, after }) => <article key={id}>
      <p><strong>{after.editor}</strong> · <time dateTime={createdAt}>{dateFormat.format(new Date(createdAt))}</time></p>
      <p>{after.reason} · {score(before)} → {score(after.snapshot)}</p>
      <details>
        <summary>Версии до и после правки</summary>
        <pre tabIndex={0} style={{ maxHeight: 350, overflow: "auto" }}>
          {JSON.stringify({ "До правки": before, "После правки": after.snapshot }, null, 2)}
        </pre>
      </details>
    </article>)}
    {cursor && <button type="button" disabled={loading} onClick={() => void load(cursor)}>Показать предыдущие правки</button>}
    <button type="button" disabled={loading} onClick={() => void load()}>Обновить историю</button>
  </details>;
}
