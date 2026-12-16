import { resolveNewsCover } from "./news-cover";
import { needsEditor, retainMentions } from "./vk-news-draft";
import { z } from "zod";
import { prisma } from "./prisma";
import { readPost, wallKey, WallError, preparePost } from "./integrations/vk-wall";
import { createWithPhotos, preparePhotos, currentPhoto } from "./vk-news-photos";
import { newsVideoFields } from "./news-video-fields";

import { safeEditorialUrl } from "./editorial-url";
import { invalidateHomeEditorial } from "./home-editorial";

const input = z
  .object({
    id: z.number().int().positive(),
    version: z.string().regex(/^[a-f0-9]{64}$/),
    draft: z
      .object({
        title: z.string().trim().min(1),
        excerpt: z.string().trim().min(1),
        body: z.string().trim(),
        category: z.enum(["Новости", "Матчи", "Лига", "Сообщество"]),
        status: z.enum(["DRAFT", "PUBLISHED"]),
        imageUrl: z.string(),
        coverRemoved: z.boolean().optional(),
        gallery: z.array(z.string()),
        videoUrl: z.string(),
        extraVideos: z.array(z.string()).default([]),
      })
      .optional(),
  })
  .strict();

export async function importPost(payload: unknown) {
  const result = input.safeParse(payload);
  if (!result.success) throw new WallError("Проверьте заголовок, анонс и поля новости", 400);
  const { id } = result.data;
  const vkSource = wallKey(id);
  const where = { vkSource };
  const existing = await prisma.news.findUnique({ where });
  if (existing) return { item: existing, created: false };
  const post = await readPost(id);
  if (post.version !== result.data.version)
    throw new WallError("Запись изменилась в ВК. Обновите ленту и проверьте публикацию заново.", 409);
  const { mentions, draft: original } = preparePost(post);
  const draft = result.data.draft ?? { ...original, status: "PUBLISHED" };
  if (!result.data.draft && needsEditor(draft)) throw new WallError("Заполните заголовок и анонс", 422);
  const { title, excerpt, body, category, videoUrl, imageUrl, gallery } = draft;
  const videos = newsVideoFields(videoUrl, draft.extraVideos);
  if (!videos || [imageUrl, ...gallery].some((src) => src && !safeEditorialUrl(src)))
    throw new WallError("Недопустимый адрес медиа", 400);
  if (post.missingPhoto && !result.data.draft) throw new WallError("Фотография ВК недоступна");

  // Only wall photos and locally uploaded files are durable choices. Resolve video previews server-side.
  const removed = result.data.draft?.coverRemoved;
  const isPhoto = imageUrl.startsWith("/uploads/news/") || currentPhoto(imageUrl, post.photos);
  const manualCover = !removed && isPhoto ? imageUrl : "";
  const { cover, gallery: photos, files } = await preparePhotos([manualCover, ...gallery], post.photos);
  const resolvedCover = await resolveNewsCover({
    imageUrl: cover,
    videoUrl: videos.videoUrl,
    coverRemoved: removed,
    thumbnail: videos.videoUrl === post.videos[0] ? post.videoCover : null,
  });
  const isPublished = draft.status === "PUBLISHED";
  const vkPublishedAt = new Date(post.date);
  try {
    const item = await createWithPhotos(
      {
        slug: "vk-" + vkSource,
        title,
        excerpt,
        body: body || null,
        category,
        ...videos,
        imageUrl: resolvedCover,
        gallery: photos,
        vkSource,
        vkPublishedAt,
        vkMentions: retainMentions(mentions, original, draft),
        isPublished,
        publishedAt: isPublished ? vkPublishedAt : null,
      },
      files,
    );
    invalidateHomeEditorial();
    return { item, created: true };
  } catch (e) {
    if (e && typeof e === "object" && "code" in e && e.code === "P2002") {
      const item = await prisma.news.findUnique({ where });
      if (item) return { item, created: false };
    }
    throw e;
  }
}
