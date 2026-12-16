import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "./route";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
async function withPhotoDirectory(check: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "vk-photo-"));
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
  try {
    await check(dir);
  } finally {
    cwd.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
}
const state = vi.hoisted(() => ({
  role: "ADMIN" as string | null,
  photo: vi.fn(),
  usage: vi.fn(),
  failCommit: false,
  list: vi.fn(),
  create: vi.fn(),
  find: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("@/lib/remote-photo", () => ({ downloadRemotePhoto: state.photo }));
vi.mock("@/lib/vk-news-video", () => ({ getVkNewsPreview: async () => null }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => (state.role ? { role: state.role } : null) }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const result = await work({
        $executeRaw: async () => 1,
        news: { create: state.create, findFirst: state.usage },
      });
      if (state.failCommit) {
        state.failCommit = false;
        throw new Error("commit acknowledgement lost");
      }
      return result;
    },
    auditLog: { create: async () => {} },
    news: { create: state.create, findUnique: state.find, findMany: state.list },
  },
}));
vi.mock("@/lib/home-editorial", () => ({ invalidateHomeEditorial: () => {} }));
const save = (body: object) =>
  POST(
    new NextRequest(url, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
const origin = "https://localhost";
const url = origin + "/api/admin/news/vk";
const feed = (query = "") => GET(new NextRequest(url + query));
const owner = -170455976;
const post = { owner_id: owner, from_id: owner, date: 1704056400, id: 50, text: "Итоги\nМатч дня" };
const vk = (items: object[], count = items.length) => Response.json({ response: { items, count } });
async function reviewed(row: typeof post) {
  const previous = globalThis.fetch;
  vi.stubGlobal("fetch", async () => vk([row]));
  try {
    const [card] = (await (await feed()).json()).items;
    return { id: card.id, version: card.version };
  } finally {
    vi.stubGlobal("fetch", previous);
  }
}
beforeEach(() => {
  state.role = "ADMIN";
  state.usage.mockReset().mockResolvedValue(null);
  state.photo.mockReset();
  state.failCommit = false;
  state.list.mockReset().mockResolvedValue([]);
  state.find.mockReset().mockResolvedValue(null);
  state.create.mockReset().mockImplementation(async ({ data }) => ({ ...data, id: "news1" }));
  vi.stubEnv("VK_API_ACCESS_TOKEN", "private-test-value");
  vi.stubGlobal("fetch", state.fetch.mockReset());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("показывает администраторам только записи сообщества с содержимым репоста и предупреждениями", async () => {
  for (const role of [null, "SECRETARY"]) {
    state.role = role;
    expect((await feed()).status).toBe(role ? 403 : 401);
  }
  state.role = "SUPER_ADMIN";
  state.fetch.mockResolvedValueOnce(
    vk([
      { ...post, copy_history: [{ text: "Финал", attachments: [{ type: "poll" }] }] },
      { ...post, id: 49, from_id: 10 },
    ]),
  );
  const r = await feed();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    items: [{ id: 50, repost: true, text: "Итоги\nМатч дня\n\nФинал", warnings: ["Опрос"] }],
    next: null,
  });
});
it("ищет в архиве с включительными границами московских суток", async () => {
  const rows = Array.from({ length: 44 }, (_, i) => ({
    ...post,
    id: 99 - i,
    text: i < 41 ? "Лига" : "МАТЧ",
    date: post.date + (i === 41 ? 86399 : i === 43 ? -1 : 0),
  }));
  state.fetch.mockImplementation(async (_url, { body }) => {
    const start = Number(body.get("offset"));
    return vk(rows.slice(start, start + Number(body.get("count"))), 44);
  });
  const page = await (await feed("?q=матч&from=2024-01-01&to=2024-01-01")).json();
  expect(page.items.map((p: { id: number }) => p.id)).toEqual([58, 57]);
  expect(page.next).toBeNull();
  expect((await feed("?from=2024-02-31")).status).toBe(400);
});
it("готовит редактируемый текст без повторов и сохраняет черновик с датой оригинала", async () => {
  const original = { ...post, text: "🔥 Итоги\n[club12|Танки] #матч победили!\n\n#лига #ЛХЛ76" };
  state.fetch.mockResolvedValueOnce(vk([original])).mockResolvedValueOnce(vk([original]));
  const [item] = (await (await feed()).json()).items;
  expect(item.draft).toMatchObject({
    title: "🔥 Итоги",
    excerpt: "Танки #матч победили!",
    body: "",
    category: "Новости",
  });
  const r = await save({ id: 50, version: item.version, draft: { ...item.draft, title: "Мой заголовок" } });
  expect(r.status).toBe(201);
  expect(await r.json()).toMatchObject({
    title: "Мой заголовок",
    isPublished: false,
    vkSource: "-170455976_50",
    vkPublishedAt: "2023-12-31T21:00:00.000Z",
    vkMentions: [{ field: "excerpt", label: "Танки", target: "club12", occurrence: 0 }],
  });
});
it("публикует в один клик, требует редактор при нехватке текста, не импортирует чужую стену", async () => {
  state.fetch
    .mockResolvedValueOnce(vk([post]))
    .mockResolvedValueOnce(vk([{ ...post, text: "Афиша" }]))
    .mockResolvedValueOnce(vk([{ ...post, owner_id: -9 }]));
  const created = await save(await reviewed(post));
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({
    title: "Итоги",
    excerpt: "Матч дня",
    isPublished: true,
    publishedAt: "2023-12-31T21:00:00.000Z",
  });
  expect((await save(await reviewed({ ...post, text: "Афиша" }))).status).toBe(422);
  expect((await save(await reviewed(post))).status).toBe(404);
});
it("совмещает статус с поиском и возвращает ранее созданную новость без перезаписи", async () => {
  const existing = { vkSource: "-170455976_50", id: "a", isPublished: false, title: "Мои правки", slug: "a" };
  state.list.mockResolvedValue([existing]);
  state.find.mockResolvedValue(existing);
  state.fetch.mockResolvedValueOnce(vk([post, { ...post, id: 49 }]));
  const page = await (await feed("?status=draft&q=итоги")).json();
  expect(page.items).toMatchObject([{ id: 50, news: { id: "a", isPublished: false } }]);
  const duplicate = await save({ id: 50, version: page.items[0].version });
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toMatchObject(existing);
});
it("сохраняет обложку в WebP один раз для двух постов, без оригинала", () =>
  withPhotoDirectory(async (dir) => {
    const src = "https://sun9-1.userapi.com/1.jpg";
    const row = {
      ...post,
      attachments: [{ type: "photo", photo: { sizes: [{ url: src, width: 2000, height: 1000 }] } }],
    };
    state.fetch.mockResolvedValueOnce(vk([row])).mockResolvedValueOnce(vk([{ ...row, id: 51 }]));
    state.photo.mockResolvedValue(
      await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "red" } })
        .jpeg()
        .toBuffer(),
    );

    const first = await (await save(await reviewed(row))).json();
    expect(first.imageUrl).toMatch(/^\/uploads\/news\/.+\.webp$/);
    expect((await (await save(await reviewed({ ...row, id: 51 }))).json()).imageUrl).toEqual(first.imageUrl);
    expect(await readdir(join(dir, "public/uploads/news"))).toHaveLength(1);
    expect(await sharp(await readFile(join(dir, "public", first.imageUrl))).metadata()).toMatchObject({
      width: 1920,
      height: 960,
      format: "webp",
    });
  }));
it("сохраняет несколько роликов с вертикальным клипом и без локальных видеофайлов", async () => {
  const record = {
    ...post,
    attachments: [
      { type: "video", video: { id: 5, owner_id: owner, type: "short_video" } },
      { type: "video", video: { id: 6, owner_id: owner } },
    ],
  };
  state.fetch.mockResolvedValueOnce(vk([record]));
  expect(await (await save(await reviewed(record))).json()).toMatchObject({
    videoUrl: "https://vk.ru/clip-170455976_5",
    extraVideos: ["https://vk.ru/video-170455976_6"],
  });
});
it("различает два успеха, пропуск и сбой ВК при последовательном импорте, разрешает повтор", async () => {
  state.fetch
    .mockResolvedValueOnce(vk([post]))
    .mockResolvedValueOnce(vk([{ ...post, id: 51 }]))
    .mockResolvedValueOnce(vk([{ ...post, id: 52, text: "" }]))
    .mockResolvedValueOnce(Response.json({ error: { error_code: 6 } }))
    .mockResolvedValueOnce(vk([{ ...post, id: 53 }]));
  const outcomes = [];
  for (const id of [50, 51, 52, 53, 53])
    outcomes.push(
      (await save(await reviewed({ ...post, id, text: id === 52 ? "" : post.text }))).headers.get(
        "X-Import-Result",
      ),
    );
  expect(outcomes).toEqual(["published", "published", "skipped", "failed", "published"]);
});
it("не передаёт ключ при отказе доступа и отделяет ошибку настройки от пустого ответа", async () => {
  vi.stubEnv("VK_API_ACCESS_TOKEN", "");
  expect((await feed()).status).toBe(503);
  vi.stubEnv("VK_API_ACCESS_TOKEN", "private-test-value");
  state.fetch.mockResolvedValueOnce(Response.json({ error: { error_code: 15, error_msg: "private-test-value" } }));
  const denied = await feed();
  expect(denied.status).toBe(403);
  expect(await denied.text()).not.toContain("private-test-value");
  state.fetch.mockRejectedValueOnce(new Error("timeout"));
  expect((await feed()).status).toBe(502);
  for (const role of ["SECRETARY", null]) {
    state.role = role;
    expect((await save({ id: 50 })).status).toBe(role ? 403 : 401);
  }
});
it("не делит ссылку на границе анонса и сохраняет слова длинного заголовка", async () => {
  const title = "Финал! " + "матч ".repeat(45) + "https://vk.ru/lhl76?example=12345678";
  state.fetch.mockResolvedValueOnce(vk([{ ...post, text: title + "\nТекст\n#лига" }]));
  const result = await (await save(await reviewed({ ...post, text: title + "\nТекст\n#лига" }))).json();
  expect(result.title).toBe("Финал!");
  expect(result.body).toBe("https://vk.ru/lhl76?example=12345678\nТекст");
  expect([result.title, result.excerpt, result.body].join(" ")).toBe(title + "\nТекст");
});
it("при невозможности получить фотографию не сообщает об успехе", async () => {
  const row = {
    ...post,
    attachments: [
      { type: "photo", photo: { sizes: [{ url: "https://sun.userapi.com/1.jpg", width: 800, height: 450 }] } },
    ],
  };
  state.fetch.mockResolvedValueOnce(vk([row]));
  state.photo.mockRejectedValueOnce(new Error("timeout"));
  expect((await save(await reviewed(row))).status).toBe(502);
});
it("сохраняет ссылки на вложенные материалы при переносе репоста", async () => {
  const row = {
    ...post,
    attachments: [{ type: "link", link: { url: "https://vk.ru/lhl76", title: "Лига" } }],
    copy_history: [{ text: "Заходите в гости" }],
  };
  state.fetch.mockResolvedValueOnce(vk([row]));
  const news = await (await save(await reviewed(row))).json();
  expect(news.excerpt).toContain("https://vk.ru/lhl76");
});
it("старый закреп не вытесняет последние 20 записей", async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ ...post, id: 99 - i, date: post.date - i }));
  state.fetch.mockResolvedValueOnce(vk([{ ...post, date: post.date - 1000, is_pinned: 1 }, ...rows]));
  const page = await (await feed()).json();
  expect(page.items.map((p: { id: number }) => p.id)).toEqual(rows.map((p) => p.id));
  expect(page.pinned.id).toBe(50);
});
it("различает тёзок и не создаёт ссылки для обычного текста", async () => {
  state.fetch.mockResolvedValueOnce(vk([{ ...post, text: "Состав\nИван, [id1|Иван] и [id2|Иван]" }]));
  const result = await (
    await save(await reviewed({ ...post, text: "Состав\nИван, [id1|Иван] и [id2|Иван]" }))
  ).json();
  expect(result.excerpt).toBe("Иван, Иван и Иван");
  expect(result.vkMentions).toMatchObject([
    { field: "excerpt", target: "id1", occurrence: 1 },
    { field: "excerpt", target: "id2", occurrence: 2 },
  ]);
});
it("пропускает посты только из эмодзи, повторов или неразделимой длинной ссылки", async () => {
  for (const text of ["🔥\n🔥", "Матч дня\nМатч дня", "Афиша\nhttps://vk.ru/" + "a".repeat(280)]) {
    state.fetch.mockResolvedValueOnce(vk([{ ...post, text }]));
    expect((await save(await reviewed({ ...post, text }))).status).toBe(422);
  }
});
it("использует миниатюру ВК для поста без фото, сохраняя собственную обложку редактора", async () => {
  const src = "https://sun.userapi.com/cover.jpg";
  const row = {
    ...post,
    attachments: [
      { type: "video", video: { id: 5, owner_id: owner, image: [{ width: 800, height: 450, url: src }] } },
    ],
  };
  state.fetch
    .mockResolvedValueOnce(vk([row]))
    .mockResolvedValueOnce(vk([row]))
    .mockResolvedValueOnce(vk([row]));
  const card = (await (await feed()).json()).items[0];
  expect(card.thumbnail).toBe(src);
  expect((await (await save({ id: 50, version: card.version })).json()).imageUrl).toBe(src);
  const draft = { ...card.draft, imageUrl: "/uploads/news/custom.webp" };
  expect((await (await save({ id: 50, version: card.version, draft })).json()).imageUrl).toBe(draft.imageUrl);
});
it("требует просмотренную версию и останавливает импорт после правки текста или вложений", async () => {
  const changed = { ...post, attachments: [{ type: "poll", poll: { id: 99 } }] };
  state.fetch.mockResolvedValueOnce(vk([post]));
  const [card] = (await (await feed()).json()).items;
  expect((await save({ id: 50 })).status).toBe(400);
  for (const updated of [changed, { ...post, text: "Перенос матча\nНовая дата" }]) {
    state.fetch.mockResolvedValueOnce(vk([updated]));
    const r = await save({ id: 50, version: card.version, ...(updated === changed ? {} : { draft: card.draft }) });
    expect(r.status).toBe(409);
    expect(r.headers.get("X-Import-Result")).toBe("skipped");
    expect((await r.json()).error).toContain("Обновите ленту");
  }
});
it("проверяет смену обложки видео, допуская обновление подписи CDN", async () => {
  const row = (url: string) => ({
    ...post,
    attachments: [{ type: "video", video: { id: 5, owner_id: owner, image: [{ width: 800, height: 450, url }] } }],
  });
  const base = "https://sun.userapi.com/";
  const original = await reviewed(row(base + "a.jpg?key=1"));
  state.fetch
    .mockResolvedValueOnce(vk([row("https://other.userapi.com/a.jpg")]))
      .mockResolvedValueOnce(vk([row(base + "b.jpg")]))
    .mockResolvedValueOnce(vk([row(base + "a.jpg?key=2")]));
  expect((await save(original)).status).toBe(409);
    expect((await save(original)).status).toBe(409);
  expect((await save(original)).status).toBe(201);
});
it("при удалении или замене видео сбрасывает только автоматическое превью", async () => {
  const src = "https://sun.userapi.com/old.jpg";
  const row = {
    ...post,
    attachments: [
      { type: "video", video: { id: 5, owner_id: owner, image: [{ width: 800, height: 450, url: src }] } },
    ],
  };
  state.fetch.mockImplementation(async () => vk([row]));
  const card = (await (await feed()).json()).items[0];
  for (const videoUrl of ["", "https://vk.ru/clip-170455976_88"]) {
    const r = await save({ id: 50, version: card.version, draft: { ...card.draft, videoUrl } });
    expect(r.status).toBe(201);
    expect((await r.json()).imageUrl).toBeNull();
  }
  const cleared = await save({
    id: 50,
    version: card.version,
    draft: { ...card.draft, imageUrl: "", coverRemoved: true },
  });
  expect((await cleared.json()).imageUrl).toBeNull();
});
it("после замены фото превью видео не скачивает превью как фото стены", async () => {
  const src = "https://sun.userapi.com/video.jpg";
  const row = {
    ...post,
    attachments: [
      { type: "photo", photo: { sizes: [{ width: 200, height: 200, url: "https://sun.userapi.com/wall.jpg" }] } },
      { type: "video", video: { id: 5, owner_id: owner, image: [{ width: 800, height: 450, url: src }] } },
    ],
  };
  state.fetch.mockImplementation(async () => vk([row]));
  const card = (await (await feed()).json()).items[0];
  const response = await save({ id: 50, version: card.version, draft: { ...card.draft, imageUrl: src } });
  expect(response.status).toBe(201);
  expect((await response.json()).imageUrl).toBe(src);
  expect(state.photo).not.toHaveBeenCalled();
});
it("при ручной правке до импорта не переносит ссылки на тёзок", async () => {
  const row = { ...post, text: "Состав\nИван, [id1|Иван] и [id2|Иван] в [club4|Танках]" };
  state.fetch.mockImplementation(async () => vk([row]));
  const card = (await (await feed()).json()).items[0];
  const response = await save({
    id: 50,
    version: card.version,
    draft: { ...card.draft, excerpt: "Иван и Иван в Танках" },
  });
  expect((await response.json()).vkMentions).toEqual([
    { field: "excerpt", label: "Танках", target: "club4", occurrence: 0 },
  ]);
});
it("ошибка создания новости не оставляет новые файлы и не удаляет общее фото", () =>
  withPhotoDirectory(async (dir) => {
    const photo = (id: number) => ({
      type: "photo",
      photo: { id, sizes: [{ width: 40, height: 30, url: "https://sun.userapi.com/" + id + ".jpg" }] },
    });
    const first = { ...post, attachments: [photo(1)] };
    const second = { ...post, id: 51, attachments: [photo(1), photo(2)] };
    state.fetch.mockResolvedValueOnce(vk([first])).mockResolvedValueOnce(vk([second]));
    state.photo.mockImplementation(async (url: URL) =>
      sharp({
        create: { width: 40, height: 30, channels: 3, background: url.pathname === "/1.jpg" ? "red" : "blue" },
      })
        .jpeg()
        .toBuffer(),
    );

    const item = await (await save(await reviewed(first))).json();
    const before = await readFile(join(dir, "public", item.imageUrl));
    state.create.mockRejectedValueOnce(new Error("simulated DB failure"));
    expect((await save(await reviewed(second))).status).toBe(500);
    expect(await readdir(join(dir, "public/uploads/news"))).toHaveLength(1);
    for (const persisted of [false, true]) {
      state.fetch.mockResolvedValueOnce(vk([second]));
      state.failCommit = true;
      state.usage.mockResolvedValueOnce(persisted ? { id: "saved" } : null);
      expect((await save(await reviewed(second))).status).toBe(500);
      const gallery = state.create.mock.calls.at(-1)?.[0].data.gallery;
      expect(state.usage).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: { OR: [{ imageUrl: gallery[0] }, { gallery: { array_contains: gallery } }] },
        }),
      );
      expect(await readdir(join(dir, "public/uploads/news"))).toHaveLength(persisted ? 2 : 1);
      expect(await readFile(join(dir, "public", item.imageUrl))).toEqual(before);
    }
  }));
it("обычная загрузка и импорт фото делят два места и освобождают их после сбоя", async () => {
  const { withAdmin } = await import("@/lib/admin-guard");
  let release!: () => void, started!: () => void;
  const both = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = 0;
  const upload = withAdmin(async () => {
    if (++entered === 2) started();
    await gate;
    return Response.json({ ok: true });
  });
  const req = () =>
    new NextRequest(origin + "/api/admin/upload", { method: "POST", headers: { origin }, body: "fixture" });
  const first = upload(req()),
    second = upload(req());
  await both;
  const row = {
    ...post,
    attachments: [
      { type: "photo", photo: { sizes: [{ url: "https://sun.userapi.com/lock.jpg", width: 30, height: 30 }] } },
    ],
  };
  state.fetch.mockImplementation(async () => vk([row]));
  state.photo.mockRejectedValue(new Error("download timeout"));
  const item = await reviewed(row);
  try {
    expect((await save(item)).status).toBe(429);
  } finally {
    release();
    await Promise.all([first, second]);
  }
  expect((await save(item)).status).toBe(502);
  expect((await upload(req())).status).toBe(200);
});
