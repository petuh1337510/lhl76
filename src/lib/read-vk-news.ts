import { prisma } from "./prisma";
import { importStatus, preparePost } from "./vk-news-draft";
import { fetchWallPage, wallKey, normalizeWallPost, WallError } from "./integrations/vk-wall";

function boundary(value: string | null) {
  if (!value) return null;
  const ms = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw new WallError("Проверьте даты", 400);
  return ms - 3 * 3600000;
}
export async function readWall(offset: number, params: URLSearchParams) {
  const from = boundary(params.get("from")),
    to = boundary(params.get("to"));
  if (from !== null && to !== null && from > to) throw new WallError("Дата начала позже конечной даты", 400);
  const q = params.get("q")?.trim().toLowerCase();
  const { items, count } = await fetchWallPage(offset);
  const limit = Math.min(20, Math.max(1, Number(params.get("limit")) || 20));
  const status = params.get("status");
  const linked = await prisma.news.findMany({
    where: { vkSource: { in: items.map((post) => wallKey(post.id)) } },
    select: { id: true, vkSource: true, slug: true, isPublished: true },
  });
  const lookup = new Map(linked.map((n) => [n.vkSource, n]));
  const matches = [];
  let pinned = null;
  let end = offset;
  for (const raw of items) {
    end++;
    const post = normalizeWallPost(raw);
    if (
      !post ||
      (from !== null && raw.date * 1000 < from) ||
      (to !== null && raw.date * 1000 >= to + 86400000) ||
      (q && !post.text.toLowerCase().includes(q))
    )
      continue;
    const news = lookup.get(post.source) ?? null;
    if (status && status !== importStatus(news)) continue;
    const card = { ...post, news, draft: preparePost(post).draft };
    if (raw.is_pinned) pinned = card;
    else matches.push(card);
    if (matches.length >= limit) break;
  }
  return { items: matches, pinned, next: items.length && end < count ? end : null };
}
