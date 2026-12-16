import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile, link, unlink } from "node:fs/promises";
import path from "node:path";
import { acquireUploadSlot } from "./upload-slots";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { remoteImageUrl } from "./remote-image-policy";
import { downloadRemotePhoto } from "./remote-photo";
import { WallError } from "./integrations/vk-wall";

function photoName(bytes: Buffer) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const id = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20, 32),
  ].join("-");
  return id + "-display.webp";
}

async function makeWebp(url: URL) {
  try {
    const bytes = await downloadRemotePhoto(url);
    const image = sharp(bytes, { limitInputPixels: 40000000, failOn: "error" });
    const info = await image.metadata();
    if (!["jpeg", "png", "webp", "gif"].includes(info.format)) throw Error();
    return await image
      .rotate()
      .resize(1920, 1920, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new WallError("Не удалось загрузить фотографию ВК. Повторите попытку.");
  }
}

// VK can renew the query signature between preview and save. Download only a freshly checked wall URL.
export function currentPhoto(src: string, available: string[]) {
  const requested = remoteImageUrl(src);
  if (!requested || available.includes(src)) return requested;
  const candidates = available
    .map(remoteImageUrl)
    .filter((url) => url && url.pathname === requested.pathname && url.hostname === requested.hostname);
  return candidates.length === 1 ? candidates[0] : null;
}
export async function preparePhotos(sources: string[], available: string[]) {
  const files = new Map<string, Buffer>();
  const paths = new Map<string, string>();
  const remote = [...new Set(sources)].filter((src) => src && !src.startsWith("/uploads/news/"));
  if (remote.length) {
    const release = acquireUploadSlot();
    if (!release) throw new WallError("Идёт обработка фотографий. Повторите попытку.", 429);

    try {
      for (const src of remote) {
        const current = currentPhoto(src, available);
        if (!current) throw new WallError("Фотографии записи изменились. Обновите ленту.", 409);
        const bytes = await makeWebp(current);
        const name = photoName(bytes);
        files.set(name, bytes);
        paths.set(src, "/uploads/news/" + name);
      }
    } finally {
      release();
    }
  }
  const [cover, ...gallery] = sources.map((src) => paths.get(src) ?? src);
  return { cover, gallery, files };
}

// Only the short filesystem commit holds this lock. Concurrent imports can share a content hash.
const lockFiles = (tx: Prisma.TransactionClient) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('vk-news-files'))`;

export async function createWithPhotos(data: Prisma.NewsCreateInput, files: Map<string, Buffer>) {
  if (!files.size) return prisma.news.create({ data });
  const dir = path.join(process.cwd(), "public/uploads/news");
  await mkdir(dir, { recursive: true });
  const created: string[] = [];
  try {
    return await prisma.$transaction(async (tx) => {
      await lockFiles(tx);
      const news = await tx.news.create({ data });
      for (const [name, bytes] of files) {
        const tmp = path.join(dir, randomUUID() + ".tmp");
        try {
          await writeFile(tmp, bytes, { flag: "wx" });
          try {
            await link(tmp, path.join(dir, name));
            created.push(name);
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
          }
        } finally {
          await unlink(tmp).catch(() => {});
        }
      }
      return news;
    });
  } catch (error) {
    // A lost commit acknowledgement is ambiguous. Recheck under the same lock before removing only our new files.
    if (created.length)
      await prisma
        .$transaction(async (tx) => {
          await lockFiles(tx);
          for (const name of created) {
            const src = "/uploads/news/" + name;
            const used = await tx.news.findFirst({
              where: { OR: [{ imageUrl: src }, { gallery: { array_contains: [src] } }] },
              select: { id: true },
            });
            if (!used) await unlink(path.join(dir, name));
          }
        })
        .catch(() => console.error("Не удалось проверить сохранение фотографий ВК после ошибки"));
    throw error;
  }
}
