import type { WallPost } from "./integrations/vk-wall";
import { safeEditorialUrl } from "./editorial-url";
export function mentionHref(target: string) {
  if (/^(id|club|public|event)\d+$/.test(target)) return "https://vk.ru/" + target;
  return target.startsWith("https://") ? safeEditorialUrl(target) : null;
}
export function importStatus(news: { isPublished: boolean } | null) {
  return news ? (news.isPublished ? "published" : "draft") : "new";
}
export function needsEditor({ title, excerpt }: { title: string; excerpt: string }) {
  const meaningful = (value: string) => /[\p{L}\p{N}]/u.test(value.replace(/https:\/\/\S+/gi, ""));
  return !meaningful(title) || !meaningful(excerpt) || title.trim().toLowerCase() === excerpt.trim().toLowerCase();
}
export type Mention = { field: "title" | "excerpt" | "body"; label: string; target: string; occurrence: number };
type ArticleFields = Record<Mention["field"], string | null>;
// A plain-text editor cannot distinguish identical names after deletion or reordering.
export function retainMentions(
  mentions: unknown,
  before: ArticleFields,
  after: Partial<ArticleFields>,
): Mention[] {
  if (!Array.isArray(mentions)) return [];
  return (mentions as Mention[]).filter(({ field, label, occurrence }) => {
    const oldText = before[field] ?? "";
    const newText = after[field] === undefined ? oldText : (after[field] ?? "");
    if (oldText === newText) return true;
    const index = newText.indexOf(label);
    if (
      occurrence !== 0 ||
      index < 0 ||
      index !== newText.lastIndexOf(label) ||
      oldText.indexOf(label) !== oldText.lastIndexOf(label)
    )
      return false;
    const word = /[\p{L}\p{N}_]/u;
    return !word.test(newText[index - 1] ?? "") && !word.test(newText[index + label.length] ?? "");
  });
}

export function prepareText(input: string, links: string[]) {
  const spans: { start: number; label: string; target: string }[] = [];
  let removed = 0;
  const text = input
    .replace(/\r/g, "")
    .trim()
    .replace(/(?:^|\s)(?:#[\p{L}\p{N}_]+(?:\s+|$))+$/u, "")
    .trim()
    .replace(
      /\[((?:club|id|public|event)\d+|https?:\/\/[^\s|\]\[]+)\|([^\]\n]+)\]/gu,
      (match, target, label, offset) => {
        if (mentionHref(target)) spans.push({ start: offset - removed, label, target });
        removed += match.length - label.length;
        return label;
      },
    );
  function prefix(value: string, limit: number, offset: number) {
    const chars = Array.from(value);
    if (chars.length <= limit) return value;
    const head = chars.slice(0, limit).join("");
    let length = (/\s/u.test(chars[limit]) ? head : head.replace(/\s+\S*$/u, "")).trimEnd().length;
    // Leave an overlong link intact in the next field for manual editing.
    if (!/\s/u.test(head) && value.startsWith("https://")) length = 0;
    const cut = spans.find((s) => s.start < offset + length && s.start + s.label.length > offset + length);
    return value.slice(0, cut ? cut.start - offset : length).trimEnd();
  }
  const first = text.split("\n", 1)[0].trim();
  const title =
    Array.from(first).length <= 120 ? first : prefix(first.match(/^.*?[.!?…](?=\s|$)/u)?.[0] ?? first, 120, 0);
  const rest = [text.slice(title.length).trim(), ...links].filter(Boolean).join("\n\n");
  const start = text.length - text.slice(title.length).trimStart().length;
  const excerpt = prefix(rest, 250, start);
  const body = rest.slice(excerpt.length).trim();
  const bodyStart = start + rest.length - rest.slice(excerpt.length).trimStart().length;
  const mentions: Mention[] = spans.map(({ start: index, label, target }) => {
    const field = index < title.length ? "title" : index < bodyStart ? "excerpt" : "body";
    const offset = field === "title" ? 0 : field === "excerpt" ? start : bodyStart;
    return { field, label, target, occurrence: text.slice(offset, index).split(label).length - 1 };
  });
  return { mentions, draft: { title, excerpt, body, category: "Новости", status: "DRAFT" as const } };
}
export function preparePost(post: WallPost) {
  const { draft, mentions } = prepareText(post.text, post.links);
  return {
    mentions,
    draft: {
      ...draft,
      videoUrl: post.videos[0] ?? "",
      extraVideos: post.videos.slice(1),
      imageUrl: post.thumbnail ?? "",
      coverMode: post.photos.length ? "image" : post.videoCover ? "video" : null,
      gallery: post.photos.slice(1),
    },
  };
}
