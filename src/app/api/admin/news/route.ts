import { retainMentions } from "@/lib/vk-news-draft";
import { newsVideoFields } from "@/lib/news-video-fields";
import { newsVideoSource } from "@/lib/news-video";
import { resolveNewsCover } from "@/lib/news-cover";
import { remoteImageUrl } from "@/lib/remote-image-policy";
import { withAdmin } from "@/lib/admin-guard";
import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { invalidateHomeEditorial } from "@/lib/home-editorial";

export const dynamic = "force-dynamic";

async function handleGET() {
  const items = await prisma.news.findMany({ orderBy: [{ publishedAt: "desc" }, { title: "asc" }] });
  return NextResponse.json({ items });
}

async function handlePOST(request: NextRequest) {
  const body = await request.json();
  if (
    body.videoUrl !== undefined &&
    body.videoUrl !== "" &&
    body.videoUrl !== null &&
    !newsVideoSource(body.videoUrl)
  ) {
    return NextResponse.json(
      { error: "Укажите ссылку на клип/видео VK, YouTube, Rutube или загрузите видеофайл" },
      { status: 400 },
    );
  }
  if (!body.title?.trim() || !body.excerpt?.trim()) {
    return NextResponse.json({ error: "Заполните заголовок и короткое описание" }, { status: 400 });
  }
  const baseSlug =
    String(body.title)
      .toLocaleLowerCase("ru")
      .replace(/[^a-zа-яё0-9]+/gi, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 70) || "news";
  const isPublished = body.status === "PUBLISHED";
  const imageUrl = await resolveNewsCover({
    imageUrl: body.imageUrl?.trim(),
    videoUrl: body.videoUrl,
    coverRemoved: body.coverRemoved === true,
  });
  const item = await prisma.news.create({
    data: {
      slug: `${baseSlug}-${randomUUID().slice(0, 6)}`,
      title: body.title.trim(),
      excerpt: body.excerpt.trim(),
      body: body.body?.trim() || null,
      category: body.category?.trim() || "Новости",
      imageUrl,
      videoUrl: body.videoUrl?.trim() || null,
      gallery: Array.isArray(body.gallery) ? body.gallery.filter((item: unknown) => typeof item === "string") : [],
      isPublished,
      publishedAt: isPublished ? new Date() : null,
    },
  });
  invalidateHomeEditorial();
  return NextResponse.json(item, { status: 201 });
}

async function handlePATCH(request: NextRequest) {
  const body = await request.json();
  if (body.videoUrl !== undefined && body.videoUrl !== null && typeof body.videoUrl !== "string")
    return NextResponse.json({ error: "Проверьте ссылку на видео" }, { status: 400 });
  if (!body.id) return NextResponse.json({ error: "Новость не выбрана" }, { status: 400 });
  const current = await prisma.news.findUnique({ where: { id: body.id } });
  if (!current) return NextResponse.json({ error: "Новость не найдена" }, { status: 404 });
  if (
    current.vkSource &&
    [body.title, body.excerpt].some((value) => value !== undefined && (typeof value !== "string" || !value.trim()))
  )
    return NextResponse.json({ error: "Заполните заголовок и короткое описание" }, { status: 400 });
  const isPublished =
    typeof body.isPublished === "boolean"
      ? body.isPublished
      : body.status
        ? body.status === "PUBLISHED"
        : current.isPublished;
  // Existing articles may have historical media formats. Validate only replacements.
  const primary = body.videoUrl === undefined ? current.videoUrl : body.videoUrl?.trim() || null;
  const additional = body.extraVideos ?? current.extraVideos ?? [];
  const changed =
    primary !== current.videoUrl || JSON.stringify(additional) !== JSON.stringify(current.extraVideos ?? []);
  const videos = changed ? newsVideoFields(primary, additional) : null;
  if (changed && !videos) return NextResponse.json({ error: "Проверьте ссылки на видео" }, { status: 400 });
  const videoUrl = videos ? videos.videoUrl : current.videoUrl;
  const requested = typeof body.imageUrl === "string" ? body.imageUrl.trim() : current.imageUrl;
  const stalePreview =
    videoUrl !== current.videoUrl && requested === current.imageUrl && remoteImageUrl(requested || "");
  const imageUrl =
    changed || typeof body.imageUrl === "string"
      ? await resolveNewsCover({
          imageUrl: stalePreview ? null : requested,
          videoUrl,
          coverRemoved: body.coverRemoved === true,
        })
      : current.imageUrl;
  const changes = {
    ...(typeof body.title === "string" ? { title: body.title.trim() } : {}),
    ...(typeof body.excerpt === "string" ? { excerpt: body.excerpt.trim() } : {}),
    ...(typeof body.body === "string" ? { body: body.body.trim() || null } : {}),
  };
  const item = await prisma.news.update({
    where: { id: current.id },
    data: {
      isPublished,
      publishedAt: isPublished ? (current.vkPublishedAt ?? current.publishedAt ?? new Date()) : null,
      ...changes,
      ...(current.vkSource && Object.keys(changes).length
        ? { vkMentions: retainMentions(current.vkMentions, current, changes) }
        : {}),
      ...(typeof body.category === "string" ? { category: body.category.trim() || "Новости" } : {}),
      ...(imageUrl !== current.imageUrl ? { imageUrl } : {}),
      ...videos,
      ...(Array.isArray(body.gallery)
        ? { gallery: body.gallery.filter((item: unknown) => typeof item === "string") }
        : {}),
    },
  });
  invalidateHomeEditorial();
  return NextResponse.json(item);
}

export const GET = withAdmin(handleGET);
export const POST = withAdmin(handlePOST);
export const PATCH = withAdmin(handlePATCH);
