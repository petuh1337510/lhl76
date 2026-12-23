import { unstable_cache } from "next/cache";
import { vkPhotoOriginal, vkPhotoPreview, type VkPhotoSize, type VkPhotoPreview } from "./vk-photo-preview";

const API_VERSION = "5.199";
const VK_ALBUM_SLUG = /^vk-photo-(\d+)-(\d+)$/;

type VkApiResult<T> = { response?: T; error?: { error_code: number; error_msg: string } };
type VkPhoto = { sizes?: VkPhotoSize[] };
export type VkAlbum = {
  id: number;
  title: string;
  description?: string;
  created?: number;
  updated?: number;
  size?: number;
  thumb_src?: string;
  sizes?: VkPhotoSize[];
};

/** With photo_sizes=1 VK returns the album cover in sizes, not necessarily thumb_src. */
export function vkAlbumCover(album: VkAlbum): string | null {
  return album.sizes?.filter(size => size.url).sort((a, b) => b.width * b.height - a.width * a.height)[0]?.url || album.thumb_src || null;
}

export type VkPhotoAlbum = {
  title: string;
  description: string | null;
  photos: string[];
  coverUrl: string | null;
  eventDate: Date | null;
};

export function parseVkAlbumUrl(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  if (!["vk.com", "www.vk.com", "m.vk.com", "vk.ru", "www.vk.ru", "m.vk.ru"].includes(url.hostname)) return null;
  const match = url.pathname.match(/^\/album(-?\d+)_(\d+)\/?$/);
  if (!match) return null;
  return { ownerId: Number(match[1]), albumId: Number(match[2]) };
}

export function vkAlbumSlug(ownerId: number, albumId: number) {
  return `vk-photo-${Math.abs(ownerId)}-${albumId}`;
}

export function parseVkAlbumSlug(slug: string) {
  const match = slug.match(VK_ALBUM_SLUG);
  return match ? { ownerId: -Number(match[1]), albumId: Number(match[2]) } : null;
}

export class VkApiError extends Error {
  constructor(public code: number) { super(`VK API: ошибка ${code}`); }
}

// Serialize photo API calls, including concurrent page visits, to avoid bursts.
let queue: Promise<unknown> = Promise.resolve();
async function vkMethod<T>(method: string, params: Record<string, string>, token: string): Promise<T> {
  const request = queue.then(() => requestVkMethod<T>(method, params, token));
  queue = request.catch(() => undefined).then(() => new Promise(resolve => setTimeout(resolve, 350)));
  return request;
}

async function requestVkMethod<T>(method: string, params: Record<string, string>, token: string): Promise<T> {
  const url = new URL(`https://api.vk.com/method/${method}`);
  const body = new URLSearchParams({ ...params, v: API_VERSION, access_token: token });
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`VK API: HTTP ${response.status}`);
  const result = (await response.json()) as VkApiResult<T>;
  if (result.error) throw new VkApiError(result.error.error_code);
  if (!result.response) throw new Error("VK API вернул пустой ответ");
  return result.response;
}

type VkPhotoAlbumSnapshot = VkPhotoAlbum & { previews: Array<VkPhotoPreview | null> };

export async function loadVkPhotoAlbumSnapshot(ownerId: number, albumId: number): Promise<VkPhotoAlbumSnapshot | null> {
  const token = process.env.VK_API_ACCESS_TOKEN;
  if (!token) throw new Error("Для синхронизации фото нужен серверный токен VK_API_ACCESS_TOKEN");
  if (!Number.isSafeInteger(ownerId) || !Number.isSafeInteger(albumId) || albumId <= 0) {
    throw new Error("Некорректная ссылка на альбом VK");
  }
  const owner_id = String(ownerId);
  const album_id = String(albumId);
  const albums = await vkMethod<{ items: VkAlbum[] }>("photos.getAlbums", {
    owner_id, album_ids: album_id, need_covers: "1", photo_sizes: "1",
  }, token).catch(error => {
    if (error instanceof VkApiError && [200, 203].includes(error.code)) return { items: [] };
    throw error;
  });
  const album = albums.items.find((item) => item.id === albumId);
  if (!album) return null;

  const photos: string[] = [];
  const previews: Array<VkPhotoPreview | null> = [];
  for (let offset = 0; ;) {
    const page = await vkMethod<{ count: number; items: VkPhoto[] }>("photos.get", {
      owner_id, album_id, photo_sizes: "1", count: "1000", offset: String(offset),
    }, token).catch(error => {
      if (error instanceof VkApiError && [200, 203].includes(error.code)) return null;
      throw error;
    });
    if (page === null) return null;
    for (const photo of page.items) {
      const original = vkPhotoOriginal(photo.sizes);
      if (original) {
        photos.push(original.url);
        previews.push(vkPhotoPreview(photo.sizes));
      }
    }
    offset += page.items.length;
    if (offset >= page.count) break;
    if (!page.items.length) throw new Error("VK вернул неполный список фотографий");
  }
  return {
    title: album.title,
    description: album.description?.trim() || null,
    photos,
    previews,
    coverUrl: vkAlbumCover(album) || photos[0] || null,
    eventDate: album.created ? new Date(album.created * 1000) : null,
  };
}

// The administration workflow persists the established string-only snapshot.
export async function loadVkPhotoAlbum(ownerId: number, albumId: number): Promise<VkPhotoAlbum | null> {
  const snapshot = await loadVkPhotoAlbumSnapshot(ownerId, albumId);
  if (!snapshot) return null;
  const { title, description, photos, coverUrl, eventDate } = snapshot;
  return { title, description, photos, coverUrl, eventDate };
}

export const getCachedVkPhotoAlbum = unstable_cache(
  loadVkPhotoAlbumSnapshot,
  ["vk-photo-album-v2"],
  { revalidate: 3600, tags: ["vk-photos"] },
);

export async function loadVkCommunityAlbums() {
  const token = process.env.VK_API_ACCESS_TOKEN;
  if (!token) throw new Error("Не настроен VK_API_ACCESS_TOKEN");
  const group = await vkMethod<{ type: string; object_id: number }>("utils.resolveScreenName", { screen_name: "lhl76" }, token);
  if (group.type !== "group" || !Number.isSafeInteger(group.object_id)) throw new Error("Не найдена группа ЛХЛ-76");
  const ownerId = -group.object_id;
  const albums: VkAlbum[] = [];
  for (let offset = 0; ;) {
    const page = await vkMethod<{ count: number; items: VkAlbum[] }>("photos.getAlbums", {
      owner_id: String(ownerId), need_covers: "1", photo_sizes: "1", count: "100", offset: String(offset),
    }, token);
    albums.push(...page.items.filter(album => album.id > 0));
    if (!page.items.length && page.count > offset) throw new Error("VK вернул неполный список альбомов");
    offset += page.items.length;
    // getAlbums count can describe this page, unlike photos.get's total count.
    if (page.items.length < 100 && page.count <= offset) break;
  }
  albums.sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || b.id - a.id);
  return { ownerId, albums };
}

export const getCachedVkCommunityAlbums = unstable_cache(loadVkCommunityAlbums,
  ["vk-lhl76-albums-v2"], { revalidate: 3600, tags: ["vk-photos"] });
