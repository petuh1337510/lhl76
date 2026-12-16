import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile, link, unlink } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { remoteImageUrl } from "./remote-image-policy";
import { downloadRemotePhoto } from "./remote-photo";
import { WallError } from "./integrations/vk-wall";

async function store(bytes: Buffer) {
  const dir = path.join(process.cwd(), "public/uploads/news");
  await mkdir(dir, { recursive: true });
  // Use a stable content ID in the existing upload manager's filename format.
  const hash = createHash("sha256").update(bytes).digest("hex");
  const id = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20, 32),
  ].join("-");
  const name = id + "-display.webp";
  const tmp = path.join(dir, randomUUID() + ".tmp");
  try {
    await writeFile(tmp, bytes, { flag: "wx" });
    try {
      await link(tmp, path.join(dir, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return "/uploads/news/" + name;
}
let activeImports = 0;
export async function savePhotos(sources: string[], available: string[]) {
  if (sources.every((src) => !src || src.startsWith("/uploads/news/"))) return sources;
  if (activeImports >= 2) throw new WallError("Идёт обработка фотографий. Повторите попытку.", 429);
  activeImports++;
  try {
    return await processPhotos(sources, available);
  } finally {
    activeImports--;
  }
}
async function processPhotos(sources: string[], available: string[]) {
  const saved: string[] = [];
  const prepared = new Map<string, Buffer>();
  for (const src of new Set(sources)) {
    if (!src || src.startsWith("/uploads/news/")) continue;
    const url = remoteImageUrl(src);
    if (!url || !available.includes(src))
      throw new WallError("Фотографии записи изменились. Обновите ленту.", 409);
    try {
      const bytes = await downloadRemotePhoto(url);
      const image = sharp(bytes, { limitInputPixels: 40000000, failOn: "error" });
      const info = await image.metadata();
      if (!["jpeg", "png", "webp", "gif"].includes(info.format)) throw Error();
      prepared.set(
        src,
        await image
          .rotate()
          .resize(1920, 1920, { fit: "inside", withoutEnlargement: true })
          .webp({ quality: 80 })
          .toBuffer(),
      );
    } catch {
      throw new WallError("Не удалось загрузить фотографию ВК. Повторите попытку.");
    }
  }
  const urls = new Map<string, string>();
  for (const [src, buffer] of prepared) urls.set(src, await store(buffer));
  for (const src of sources) saved.push(urls.get(src) ?? src);
  return saved;
}
