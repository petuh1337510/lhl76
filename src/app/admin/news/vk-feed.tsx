"use client";
import { useEffect, useRef, useState } from "react";
import { AlbumImage } from "@/components/album-image";
import { NewsVideo } from "@/components/news-video";
import type { WallPost } from "@/lib/integrations/vk-wall";
import type { Draft } from "./page";
import styles from "./vk-feed.module.css";

import { needsEditor, importStatus } from "@/lib/vk-news-draft";
const waitForVkRateLimit = () => new Promise((resolve) => setTimeout(resolve, 360));
const dateFormat = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Moscow",
});
type Card = WallPost & { draft: Draft; news: Linked | null };
type Linked = { id: string; slug: string; isPublished: boolean; vkSource: string | null };
type Reviewed = Pick<WallPost, "id" | "version">;
type Outcome = Reviewed & { result: "published" | "skipped" | "failed"; message: string; slug?: string };
async function publish({ id, version }: Reviewed): Promise<Outcome> {
  try {
    const response = await fetch("/api/admin/news/vk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, version }),
    });
    const data = await response.json();
    const result = response.headers.get("X-Import-Result");
    if (!response.ok)
      return {
        id,
        version,
        result: result === "skipped" ? "skipped" : "failed",
        message: data.error || "Ошибка публикации",
      };
    return {
      id,
      version,
      result: result === "published" ? "published" : "skipped",
      message: result === "published" ? data.title : "Уже добавлено",
      slug: data.isPublished ? data.slug : undefined,
    };
  } catch {
    return { id, version, result: "failed", message: "Ошибка соединения. Повторите попытку." };
  }
}
export function VkFeed({
  prepare,
  saving,
  setSaving,
  refresh,
  items,
  edit,
}: {
  items: Linked[];
  edit: (id: string) => void;
  prepare: (draft: Draft) => void;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  refresh: () => Promise<Linked[]>;
}) {
  const [selected, select] = useState<Reviewed[]>([]);
  const [report, setReport] = useState<Outcome[]>([]);
  const [total, setTotal] = useState(0);
  async function publishSelected(batch: Reviewed[]) {
    setSaving(true);
    setTotal(batch.length);
    setReport([]);
    const results: Outcome[] = [];
    try {
      for (const post of batch) {
        if (results.length) await waitForVkRateLimit();
        results.push(await publish(post));
        setReport([...results]);
      }
      select(results.filter((r) => r.result === "failed").map(({ id, version }) => ({ id, version })));
      await refresh();
    } catch {
      setError("Не удалось обновить статусы. Обновите страницу.");
    } finally {
      setSaving(false);
    }
  }
  function editPost(post: Card) {
    prepare({ ...post.draft, vkId: post.id, vkVersion: post.version });
  }
  async function publishOrEdit(post: Card) {
    if (needsEditor(post.draft)) return editPost(post);
    await publishSelected([post]);
  }
  const [posts, setPosts] = useState<Card[]>([]);
  const [carry, setCarry] = useState<Card | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<number | null>(null);
  const active = useRef<AbortController | null>(null);
  const criteria = useRef("");
  const retryOffset = useRef(0);
  async function load(offset = 0, carryOver: Card | null = null) {
    if (!offset) {
      select([]);
      setCarry(null);
    }
    retryOffset.current = offset;
    active.current?.abort();
    const controller = (active.current = new AbortController());
    setBusy(true);
    setError("");
    try {
      let cursor: number | null = offset;
      const collected: Card[] = [];
      let pinned = carryOver;
      do {
        const response: Response = await fetch(
          "/api/admin/news/vk?" + criteria.current + "&offset=" + cursor + "&limit=" + (20 - collected.length),
          { signal: controller.signal, cache: "no-store" },
        );
        const data = await response.json();
        if (!response.ok) throw Error(data.error || "Ошибка загрузки ВК");
        if (controller.signal.aborted) return;
        pinned = data.pinned ?? pinned;
        collected.push(...data.items);
        cursor = data.next;
        if (cursor !== null && collected.length < 20) await waitForVkRateLimit();
      } while (cursor !== null && collected.length < 20 && !controller.signal.aborted);
      if (controller.signal.aborted) return;
      // Keep an older pinned post aside until its chronological page is reached.
      const last = collected.at(-1);
      if (pinned && (!last || pinned.date >= last.date || (cursor === null && collected.length < 20))) {
        collected.push(pinned);
        collected.sort((a, b) => b.date.localeCompare(a.date));
        pinned = collected.length > 20 ? collected.pop()! : null;
      }
      setCarry(pinned);
      setPosts((old) =>
        [...new Map<number, Card>([...(offset ? old : []), ...collected].map((p) => [p.id, p])).values()].sort(
          (a, b) => b.date.localeCompare(a.date),
        ),
      );
      setNext(cursor);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Не удалось загрузить ленту");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    void load();
    return () => active.current?.abort();
  }, []);
  useEffect(() => {
    const bySource = new Map(items.map((item) => [item.vkSource, item]));
    const update = (post: Card) => ({ ...post, news: bySource.get(post.source) ?? post.news });
    setPosts((old) => old.map(update));
    setCarry((old) => old && update(old));
  }, [items]);
  const currentStatus = new URLSearchParams(criteria.current).get("status");
  const visible = posts.filter(({ news }) => !currentStatus || currentStatus === importStatus(news));
  const eligible = visible.filter((post) => !post.news).map(({ id, version }) => ({ id, version }));
  const versions = new Map(selected.map(({ id, version }) => [id, version]));
  const picked = eligible.filter(({ id, version }) => versions.get(id) === version);
  const failures = report.filter((r) => r.result === "failed");
  return (
    <section className={styles.feed} aria-label="Лента ВК">
      <header>
        <h2>ЛХЛ-76 · ВКонтакте</h2>
        <button disabled={busy || saving} onClick={() => load()}>
          Обновить
        </button>
      </header>
      <form
        className={styles.tools}
        onSubmit={(e) => {
          e.preventDefault();
          criteria.current = new URLSearchParams(
            new FormData(e.currentTarget) as unknown as Record<string, string>,
          ).toString();
          setPosts([]);
          setNext(null);
          void load();
        }}
        onReset={() => {
          criteria.current = "";
          setPosts([]);
          setNext(null);
          void load();
        }}
      >
        <input name="q" placeholder="Поиск по тексту" aria-label="Поиск по тексту" />
        <label>
          С <input type="date" name="from" />
        </label>
        <label>
          По <input type="date" name="to" />
        </label>
        <select name="status" aria-label="Статус импорта">
          <option value="">Все</option>
          <option value="new">Не импортированы</option>
          <option value="published">Опубликованы</option>
          <option value="draft">Черновики</option>
        </select>
        <button disabled={saving} className={styles.primary}>
          Найти
        </button>
        <button disabled={saving} type="reset">
          Сбросить
        </button>
      </form>
      {error && (
        <div role="alert">
          {error}{" "}
          <button onClick={() => load(retryOffset.current, retryOffset.current ? carry : null)}>Повторить</button>
        </div>
      )}
      {!!eligible.length && (
        <div className={styles.actions}>
          <label>
            <input
              type="checkbox"
              disabled={saving}
              checked={eligible.length === picked.length}
              onChange={(e) => select(e.target.checked ? eligible : [])}
            />{" "}
            Выбрать все
          </label>
          <button
            className={styles.primary}
            disabled={saving || !picked.length}
            onClick={() => publishSelected(picked)}
          >
            Опубликовать выбранные ({picked.length})
          </button>
        </div>
      )}
      {(saving || report.length > 0) && (
        <div className={styles.report}>
          <strong role="status">
            {saving ? "Обработка " + report.length + " из " + total : "Итог импорта"} · Опубликовано{" "}
            {report.filter((r) => r.result === "published").length} · Пропущено{" "}
            {report.filter((r) => r.result === "skipped").length} · Ошибок {failures.length}
          </strong>
          <ul>
            {report.map((r) => (
              <li key={r.id}>
                Пост №{r.id} ·{" "}
                {r.result === "failed" ? "Ошибка" : r.result === "skipped" ? "Пропущено" : "Опубликовано"} ·{" "}
                {r.slug ? (
                  <a href={"/news/" + r.slug} target="_blank" rel="noreferrer">
                    {r.message} ↗
                  </a>
                ) : (
                  r.message
                )}
              </li>
            ))}
          </ul>
          {!saving && !!failures.length && (
            <button onClick={() => publishSelected(failures)}>Повторить неудачные</button>
          )}
          {!saving && <button onClick={() => setReport([])}>Закрыть отчёт</button>}
        </div>
      )}
      {visible.map((post) => (
        <article key={post.id}>
          <div className={styles.row}>
            {!post.news && (
              <input
                type="checkbox"
                aria-label={"Выбрать пост " + post.id}
                disabled={saving}
                checked={versions.get(post.id) === post.version}
                onChange={(e) =>
                  select(
                    e.target.checked
                      ? [...picked, { id: post.id, version: post.version }]
                      : picked.filter(({ id }) => id !== post.id),
                  )
                }
              />
            )}
            {post.thumbnail && (
              <div className={styles.thumb}>
                <AlbumImage src={post.thumbnail} alt="" direct />
              </div>
            )}
            <div className={styles.copy}>
              <small>
                {dateFormat.format(new Date(post.date))} {post.repost && " · Репост"}
              </small>
              <button
                className={styles.summary}
                aria-expanded={opened === post.id}
                onClick={() => setOpened(opened === post.id ? null : post.id)}
              >
                {post.draft.title || "Публикация без текста"}
              </button>
              {post.draft.excerpt && (
                <p className={styles.excerpt}>
                  {post.draft.excerpt.slice(0, 140)}
                  {post.draft.excerpt.length > 140 ? "…" : ""}
                </p>
              )}
              <small>
                Фото {post.photos.length} · Видео {post.videos.length}
              </small>
              {post.warnings.length > 0 && <p>Только в ВК — {post.warnings.join(", ")}</p>}
            </div>
            <button onClick={() => setOpened(opened === post.id ? null : post.id)}>
              {opened === post.id ? "Свернуть" : "Предпросмотр"}
            </button>
          </div>
          <div className={styles.actions}>
            {post.news ? (
              <>
                <strong
                  style={{
                    color: post.news.isPublished ? "var(--admin-success-ink)" : "var(--admin-warning-ink)",
                  }}
                >
                  {post.news.isPublished ? "Опубликовано" : "Черновик"}
                </strong>
                {post.news.isPublished && (
                  <a href={"/news/" + post.news.slug} target="_blank" rel="noreferrer">
                    Открыть на сайте ↗
                  </a>
                )}
                <button disabled={saving} onClick={() => edit(post.news!.id)}>
                  Редактировать
                </button>
              </>
            ) : (
              <>
                <small>Не импортировано</small>
                <button className={styles.primary} disabled={saving} onClick={() => publishOrEdit(post)}>
                  Опубликовать
                </button>
                <button disabled={saving} onClick={() => editPost(post)}>
                  Редактировать
                </button>
              </>
            )}
          </div>
          {opened === post.id && (
            <section className={styles.detail}>
              <p>{post.text}</p>
              {post.links.map((href) => (
                <a href={href} target="_blank" rel="noreferrer" key={href}>
                  {href}
                </a>
              ))}
              <div>
                {post.photos.map((src, i) => (
                  <AlbumImage key={i} direct src={src} alt={"Фото " + (i + 1)} />
                ))}
              </div>
              {post.videos.map((src) => (
                <NewsVideo key={src} source={src} title="Видео ВК" poster={null} />
              ))}
              <a href={post.url} target="_blank" rel="noreferrer">
                Пост ВКонтакте ↗
              </a>
            </section>
          )}
        </article>
      ))}
      {busy ? (
        <p role="status">Загружаем записи…</p>
      ) : !error && !visible.length && next === null ? (
        <p>Нет подходящих записей</p>
      ) : null}
      {next === null && carry && (
        <button
          onClick={() => {
            setPosts((old) => [...old, carry]);
            setCarry(null);
          }}
        >
          Загрузить ещё
        </button>
      )}
      {next !== null && (
        <button disabled={busy} onClick={() => load(next, carry)}>
          Загрузить ещё
        </button>
      )}
    </section>
  );
}
