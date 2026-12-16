import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const m = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), current: vi.fn(), preview: vi.fn() }));
vi.mock("@/lib/admin-guard", () => ({ withAdmin: (fn: unknown) => fn }));
vi.mock("@/lib/prisma", () => ({
  prisma: { news: { create: m.create, update: m.update, findUnique: m.current } },
}));
vi.mock("@/lib/home-editorial", () => ({ invalidateHomeEditorial: vi.fn() }));
vi.mock("@/lib/vk-news-video", () => ({ getVkNewsPreview: m.preview }));
import { POST, PATCH } from "./route";
const clip = "https://vk.ru/clip-170455976_456240126";
const request = (body: object) =>
  new NextRequest("http://localhost/api/admin/news", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.resetAllMocks();
  m.create.mockImplementation(async ({ data }) => ({ id: "test", ...data }));
  m.update.mockImplementation(async ({ data }) => ({ id: "test", ...data }));
  m.preview.mockResolvedValue({ thumbnail: "https://sun9.userapi.com/cover.jpg" });
  m.current.mockResolvedValue({ id: "test", videoUrl: clip, imageUrl: "/uploads/custom.jpg", isPublished: false });
});
it("saves a clip with text, gallery and automatic cover", async () => {
  const response = await POST(
    request({
      title: "Clip",
      excerpt: "News",
      body: "Full text",
      videoUrl: clip,
      gallery: ["/uploads/photo.jpg"],
    }),
  );
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({
    videoUrl: clip,
    body: "Full text",
    gallery: ["/uploads/photo.jpg"],
    imageUrl: "https://sun9.userapi.com/cover.jpg",
    isPublished: false,
  });
});
it("preserves the manual cover and supports publication without changing media", async () => {
  await PATCH(request({ id: "test", isPublished: true }));
  expect(m.preview).not.toHaveBeenCalled();
  expect(m.update.mock.calls[0][0].data).toMatchObject({ isPublished: true });
  expect(m.update.mock.calls[0][0].data).not.toHaveProperty("videoUrl");
  await PATCH(
    request({ id: "test", videoUrl: clip, imageUrl: "/uploads/replacement.jpg", body: "Changed", gallery: [] }),
  );
  expect(m.update.mock.calls[1][0].data).toMatchObject({
    imageUrl: "/uploads/replacement.jpg",
    body: "Changed",
    gallery: [],
  });
});
it("keeps news saveable if VK is unavailable, and rejects unsafe video URLs", async () => {
  m.preview.mockResolvedValue(null);
  expect((await POST(request({ title: "Clip", excerpt: "News", videoUrl: clip }))).status).toBe(201);
  expect(m.create.mock.calls[0][0].data.imageUrl).toBeNull();
  expect((await POST(request({ title: "Bad", excerpt: "Bad", videoUrl: "javascript:alert(1)" }))).status).toBe(
    400,
  );
});
it("подбирает отсутствующую обложку при сохранении импортированной новости, но учитывает удаление", async () => {
  m.current.mockResolvedValue({ id: "test", vkSource: "-123_1", videoUrl: clip, imageUrl: null });
  const response = await PATCH(request({ id: "test", videoUrl: clip, imageUrl: "" }));
  expect((await response.json()).imageUrl).toBe("https://sun9.userapi.com/cover.jpg");
  m.current.mockResolvedValue({
    id: "test",
    vkSource: "-123_1",
    videoUrl: clip,
    imageUrl: "https://sun9.userapi.com/cover.jpg",
  });
  const cleared = await PATCH(request({ id: "test", videoUrl: clip, imageUrl: "", coverRemoved: true }));
  expect((await cleared.json()).imageUrl).toBeNull();
});
it("сохраняет отдельную обложку из ВК при добавлении первого видео", async () => {
  const imageUrl = "https://sun.userapi.com/original.jpg";
  m.current.mockResolvedValue({ id: "test", videoUrl: null, imageUrl });
  const response = await PATCH(request({ id: "test", videoUrl: clip, imageUrl }));
  expect(response.status).toBe(200);
  expect(m.update.mock.calls[0][0].data).not.toHaveProperty("imageUrl");
  expect(m.preview).not.toHaveBeenCalled();
});
it("не восстанавливает удалённую обложку после повторного открытия редактора", async () => {
  const initial = { id: "test", videoUrl: clip, imageUrl: "https://sun.userapi.com/old.jpg", coverMode: "video" };
  m.current.mockResolvedValue(initial);
  const change = await (await PATCH(request({ id: "test", imageUrl: "", coverRemoved: true }))).json();
  expect(change).toMatchObject({ imageUrl: null, coverMode: "removed" });
  m.current.mockResolvedValue({ ...initial, ...change });
  await PATCH(request({ id: "test", title: "Правка", imageUrl: "", videoUrl: clip }));
  expect(m.preview).not.toHaveBeenCalled();
  expect(m.update.mock.calls[1][0].data).not.toHaveProperty("imageUrl");
});
it("отклоняет недопустимые ссылки галереи при создании и изменении", async () => {
  const data = { id: "test", title: "Матч", excerpt: "Счёт", gallery: ["/uploads/news/a.webp", "javascript:bad"] };
  expect((await POST(request(data))).status).toBe(400);
  expect((await PATCH(request(data))).status).toBe(400);
  expect(m.update).not.toHaveBeenCalled();
  expect(m.create).not.toHaveBeenCalled();
});
it("снимает старую новость с неподдерживаемой ссылкой и допускает правки текста без замены видео", async () => {
  const videoUrl = "/legacy-media/archive.mp4";
  m.current.mockResolvedValue({ id: "test", videoUrl, imageUrl: null, isPublished: true, extraVideos: [] });
  const removed = await PATCH(request({ id: "test", isPublished: false }));
  expect(removed.status).toBe(200);
  expect(await removed.json()).toMatchObject({ isPublished: false, publishedAt: null });
  expect((await PATCH(request({ id: "test", title: "Правка", videoUrl, extraVideos: [] }))).status).toBe(200);
  expect((await PATCH(request({ id: "test", videoUrl: "/legacy-media/another.mp4" }))).status).toBe(400);
});
it("удаляет устаревшие привязки тёзок при редактировании опубликованной новости", async () => {
  m.current.mockResolvedValue({
    id: "test",
    vkSource: "-123_1",
    excerpt: "Иван и Иван",
    vkMentions: [
      { field: "excerpt", label: "Иван", target: "id1", occurrence: 0 },
      { field: "excerpt", label: "Иван", target: "id2", occurrence: 1 },
    ],
  });
  const response = await PATCH(request({ id: "test", excerpt: "Иван" }));
  expect((await response.json()).vkMentions).toEqual([]);
});
