import { z } from "zod";
import { prisma } from "./prisma";
import { readPost, wallId, WallError } from "./integrations/vk-wall";
import { preparePost } from "./integrations/vk-wall";
import { savePhotos } from "./vk-news-photos";
import { newsVideoSource, vkNewsVideo } from "./news-video";
import { safeEditorialUrl } from "./editorial-url";
import { invalidateHomeEditorial } from "./home-editorial";

const input = z
  .object({
    id: z.number().int().positive(),
    draft: z
      .object({
        title: z.string().trim().min(1),
        excerpt: z.string().trim().min(1),
        body: z.string().trim(),
        category: z.enum(["Новости", "Матчи", "Лига", "Сообщество"]),
        status: z.enum(["DRAFT", "PUBLISHED"]),
        imageUrl: z.string(),
        gallery: z.array(z.string()),
        videoUrl: z.string(),
        extraVideos: z
          .array(z.string().refine((src) => !!vkNewsVideo(src)))
          .max(50)
          .default([]),
      })
      .optional(),
  })
  .strict();

export async function importPost(payload: unknown) {
  const result = input.safeParse(payload);
  if (!result.success) throw new WallError("Проверьте заголовок, анонс и поля новости", 400);
  const { id } = result.data;
  const vkSource = wallId + "_" + id;
  const where = { vkSource };
  const existing = await prisma.news.findUnique({ where });
  if (existing) return { item: existing, created: false };
  const post = await readPost(id);
  const { mentions, draft: original } = preparePost(post);
  const draft = result.data.draft ?? { ...original, status: "PUBLISHED" };
  if (!draft.title || !draft.excerpt) throw new WallError("Заполните заголовок и анонс", 422);
  const { title, excerpt, body, category, videoUrl, imageUrl, gallery } = draft;
  if (
    (videoUrl && !newsVideoSource(videoUrl)) ||
    [imageUrl, ...gallery].some((src) => src && !safeEditorialUrl(src))
  )
    throw new WallError("Недопустимый адрес медиа", 400);
  if (post.warnings.includes("Недоступная фотография")) throw new WallError("Фотография ВК недоступна");
  const [cover, ...photos] = await savePhotos([imageUrl, ...gallery], post.photos);
  const videos = [videoUrl, ...draft.extraVideos].filter(Boolean);
  const isPublished = draft.status === "PUBLISHED";
  const vkPublishedAt = new Date(post.date);
  try {
    const item = await prisma.news.create({
      data: {
        slug: "vk-" + vkSource,
        title,
        excerpt,
        body: body || null,
        category,
        videoUrl: videos[0] || null,
        extraVideos: videos.slice(1),
        imageUrl: cover || null,
        gallery: photos,
        vkSource,
        vkPublishedAt,
        vkMentions: mentions,
        isPublished,
        publishedAt: isPublished ? vkPublishedAt : null,
      },
    });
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
