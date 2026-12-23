import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn(), catalogue: vi.fn(), album: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { mediaAlbum: { findMany: mocks.findMany, findUnique: mocks.findUnique } } }));
vi.mock("@/lib/integrations/vk-photos", () => ({ getCachedVkCommunityAlbums: mocks.catalogue, getCachedVkPhotoAlbum: mocks.album, parseVkAlbumSlug: (slug: string) => slug.startsWith("vk-photo-") ? { ownerId: -123, albumId: 456 } : null }));
import { getPublicMediaAlbum, getPublicMediaAlbums } from "./public-media";
const saved = { id: "a", slug: "vk-photo-123-456", title: "Старое", photos: ["https://old.example/a.jpg"], description: "Старое описание", coverUrl: "old", eventDate: new Date(), isPublished: true };
const fresh = { title: "Новое", description: null, photos: [], previews: [], coverUrl: null, eventDate: new Date() };
const metadata = {
  id: 456, title: "VK", size: 38, created: 1794268800,
  sizes: [
    { url: "https://sun9.userapi.com/preview.jpg", width: 640, height: 853 },
    { url: "https://sun9.userapi.com/original.jpg", width: 1920, height: 2560 },
  ],
};
beforeEach(() => { vi.resetAllMocks(); mocks.findMany.mockResolvedValue([saved]); mocks.findUnique.mockResolvedValue(saved); mocks.catalogue.mockResolvedValue({ ownerId: -123, albums: [metadata] }); mocks.album.mockResolvedValue(fresh); });
describe("public VK gallery", () => {
  it("uses catalogue metadata and never requests the photos of each album", async () => {
    const result = await getPublicMediaAlbums();
    expect(result[0]).toMatchObject({ title: "VK", photoCount: 38, cover: { url: metadata.sizes[0].url } });
    expect(result[0].eventDate).toBeInstanceOf(Date);
    expect(result[0]).not.toHaveProperty("photos");
    expect(mocks.album).not.toHaveBeenCalled();
  });
  it("restores an album date serialized by the Next cache", async () => { mocks.album.mockResolvedValue({ ...fresh, eventDate: "2026-11-10T00:00:00.000Z" }); expect((await getPublicMediaAlbum(saved.slug))?.eventDate).toBeInstanceOf(Date); });
  it("accepts empty albums and cleared metadata without reviving deleted photos", async () => { expect(await getPublicMediaAlbum(saved.slug)).toMatchObject({ photos: [], description: null, coverUrl: null, title: "Новое" }); });
  it("hides missing albums but preserves their publication choice for recovery", async () => { mocks.catalogue.mockResolvedValueOnce({ ownerId: -123, albums: [] }); expect(await getPublicMediaAlbums()).toEqual([]); expect(saved.isPublished).toBe(true); expect(await getPublicMediaAlbums()).toHaveLength(1); });
  it("keeps last known information during temporary API failures", async () => { mocks.catalogue.mockRejectedValue(new Error("timeout")); mocks.album.mockRejectedValue(new Error("rate limit")); expect(await getPublicMediaAlbum(saved.slug)).toMatchObject({ title: saved.title, photos: saved.photos, vkError: true }); });
  it("keeps saved catalogue and original links without loading oversized previews on failure", async () => {
    mocks.catalogue.mockRejectedValue(new Error("timeout"));
    mocks.album.mockRejectedValue(new Error("rate limit"));
    expect(await getPublicMediaAlbums()).toMatchObject([{ title: saved.title, photoCount: 1, cover: null, vkError: true }]);
    expect(mocks.album).not.toHaveBeenCalled();
    expect(await getPublicMediaAlbum(saved.slug)).toMatchObject({ photos: saved.photos, previews: [null], vkError: true });
  });
  it("preserves local albums and authoritative zero counts", async () => {
    mocks.findMany.mockResolvedValue([saved, { ...saved, slug: "local", id: "local", coverUrl: "/uploads/local.jpg" }]);
    mocks.catalogue.mockResolvedValue({ ownerId: -123, albums: [{ ...metadata, size: 0 }] });
    const result = await getPublicMediaAlbums();
    expect(result.find(album => album.slug === saved.slug)?.photoCount).toBe(0);
    expect(result.find(album => album.slug === "local")).toMatchObject({ photoCount: 1, cover: { url: "/uploads/local.jpg" }, direct: false });
  });
  it("hides explicitly inaccessible albums", async () => { mocks.album.mockResolvedValue(null); expect(await getPublicMediaAlbum(saved.slug)).toBeNull(); });
  it("does not load all albums to view one", async () => { await getPublicMediaAlbum(saved.slug); expect(mocks.findMany).not.toHaveBeenCalled(); expect(mocks.album).toHaveBeenCalledTimes(1); });
  it("does not expose unpublished albums", async () => { mocks.findUnique.mockResolvedValue({ ...saved, isPublished: false }); expect(await getPublicMediaAlbum(saved.slug)).toBeNull(); expect(mocks.album).not.toHaveBeenCalled(); });
});
