import { createHash } from "node:crypto";
import { safeEditorialUrl } from "@/lib/editorial-url";
import { remoteImageUrl } from "@/lib/remote-image-policy";

export const wallId = -170455976;
export const wallKey = (id: number) => wallId + "_" + id;
type Size = { width: number; height: number; url: string };
function imageIdentity(src: string) {
  const url = new URL(src);
  return url.origin + url.pathname;
}
function bestImage(sizes: Size[] = []) {
  return sizes.filter((s) => remoteImageUrl(s.url)).sort((a, b) => b.width * b.height - a.width * a.height)[0]
    ?.url;
}
type Attachment = {
  type: string;
  link?: { url: string };
  photo?: { sizes?: Size[] };
  video?: { owner_id: number; id: number; type?: string; image?: Size[] };
  clip?: { owner_id: number; id: number; image?: Size[] };
};
type RecordPart = { id?: number; owner_id?: number; edited?: number; text?: string; attachments?: Attachment[] };
type RecordVK = RecordPart & {
  id: number;
  date: number;
  owner_id: number;
  from_id: number;
  copy_history?: RecordPart[];
  is_pinned?: number;
};
type PageVK = { count: number; items: RecordVK[] };

export class WallError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

async function call(method: string, params: Record<string, string>) {
  const access_token = process.env.VK_API_ACCESS_TOKEN;
  if (!access_token) throw new WallError("Подключение ВК не настроено на сервере.", 503);
  try {
    const response = await fetch("https://api.vk.com/method/" + method, {
      method: "POST",
      body: new URLSearchParams({ ...params, v: "5.199", access_token }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if ([5, 7, 15, 27, 28, 30, 200, 203, 210].includes(result.error?.error_code))
      throw new WallError("ВК не разрешил чтение стены. Проверьте права подключения.", 403);
    const page: PageVK = Array.isArray(result.response)
      ? { count: result.response.length, items: result.response }
      : result.response;
    if (!Array.isArray(page?.items)) throw new Error();
    return page;
  } catch (e) {
    if (e instanceof WallError) throw e;
    throw new WallError("Не удалось получить записи ВК. Повторите попытку.");
  }
}
export function normalizeWallPost(post: RecordVK) {
  if (
    post.owner_id !== wallId ||
    post.from_id !== wallId ||
    !Number.isSafeInteger(post.id) ||
    !Number.isSafeInteger(post.date)
  )
    return null;
  const parts = [post, ...(post.copy_history ?? [])];
  const text = parts
    .map((p) => p.text?.trim())
    .filter(Boolean)
    .join("\n\n");
  const links = new Set<string>();
  let videoCover: string | undefined;
  let missingPhoto = false;
  const photos: string[] = [],
    videos: string[] = [],
    warnings = new Set<string>();
  for (const a of parts.flatMap((part) => part.attachments ?? [])) {
    const video = a.clip ?? a.video;
    if (a.type === "link" && a.link?.url?.startsWith("https://") && safeEditorialUrl(a.link.url)) {
      if (!text.includes(a.link.url)) links.add(a.link.url);
    } else if (a.type === "photo") {
      const photo = bestImage(a.photo?.sizes);
      if (!photo) {
        missingPhoto = true;
        warnings.add("Недоступная фотография");
      } else photos.push(photo);
    } else if (video && Number.isSafeInteger(video.owner_id) && Number.isSafeInteger(video.id)) {
      if (!videos.length) videoCover = bestImage(video.image);
      const clip = a.type === "clip" || a.video?.type === "short_video" || a.video?.type === "clip";
      videos.push("https://vk.ru/" + (clip ? "clip" : "video") + video.owner_id + "_" + video.id);
    } else warnings.add(a.type === "poll" ? "Опрос" : a.type === "doc" ? "Документ" : "Другое вложение");
  }
  // Bind publication to the reviewed content, ignoring changing counters and signed CDN query strings.
  const version = createHash("sha256")
    .update(
      JSON.stringify({
        date: post.date,
        parts: parts.map((part) => [
          part.owner_id,
          part.id,
          part.edited,
          part.text,
          part.attachments?.map((a) => {
            const item = (a as Record<string, unknown>)[a.type] as
              { id?: number; owner_id?: number; title?: string; question?: string } | undefined;
            return [a.type, item?.owner_id, item?.id, item?.title, item?.question, a.link?.url];
          }) ?? [],
        ]),
        videos,
        photos: photos.map(imageIdentity),
        videoCover: videoCover && imageIdentity(videoCover),
        missingPhoto,
      }),
    )
    .digest("hex");
  return {
    version,
    source: wallKey(post.id),
    id: post.id,
    date: new Date(post.date * 1000).toISOString(),
    text,
    links: [...links],
    repost: parts.length > 1,
    photos,
    missingPhoto,
    videoCover,
    thumbnail: photos[0] ?? videoCover ?? null,
    videos,
    warnings: [...warnings],
    url: "https://vk.ru/wall" + wallKey(post.id),
  };
}
export type WallPost = NonNullable<ReturnType<typeof normalizeWallPost>>;
export async function fetchWallPage(offset: number) {
  return await call("wall.get", {
    owner_id: String(wallId),
    filter: "owner",
    offset: String(offset),
    count: "100",
  });
}
export async function readPost(id: number) {
  const { items } = await call("wall.getById", { posts: wallKey(id) });
  const item = items.find((post) => post.id === id);
  const post = item && normalizeWallPost(item);
  if (!post) throw new WallError("Запись недоступна на стене ЛХЛ-76", 404);
  return post;
}
