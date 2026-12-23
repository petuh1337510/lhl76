import { describe, expect, it } from "vitest";
import { vkPhotoOriginal, vkPhotoPreview } from "./vk-photo-preview";

const original = { url: "https://sun9.userapi.com/original.jpg", width: 1920, height: 2560 };
const small = { url: "https://sun9.userapi.com/small.jpg", width: 240, height: 320 };
const large = { url: "https://sun9.userapi.com/large.jpg", width: 640, height: 853 };

describe("VK image variants", () => {
  it("retains CDN URLs and excludes the original and oversized duplicates from responsive previews", () => {
    const sizes = [original, { ...original, url: "https://sun9.userapi.com/base.jpg" }, small, large];
    expect(vkPhotoOriginal(sizes)).toEqual(original);
    expect(vkPhotoPreview(sizes)).toEqual({ url: large.url, srcSet: `${small.url} 240w, ${large.url} 640w`, fallbackUrl: small.url });
    expect(vkPhotoPreview(sizes, 480)).toEqual({ url: small.url, srcSet: `${small.url} 240w` });
  });
  it("does not automatically download the only available original", () => {
    expect(vkPhotoPreview([original])).toBeNull();
    expect(vkPhotoPreview([original], 1080, original.url)).toBeNull();
    expect(vkPhotoPreview([], 1080, small.url)).toEqual({ url: small.url });
  });
  it("does not mix cropped variants with the original aspect ratio", () => {
    expect(vkPhotoPreview([original, { ...small, height: 100 }, large])?.srcSet).toBe(`${large.url} 640w`);
  });
});
