export type VkPhotoSize = { url: string; width: number; height: number };
export type VkPhotoPreview = { url: string; srcSet?: string; fallbackUrl?: string };

function isCdnUrl(url: unknown): url is string {
  if (typeof url !== "string" || /\s/.test(url)) return false;
  try { return new URL(url).protocol === "https:"; }
  catch { return false; }
}

export function vkPhotoOriginal(sizes: VkPhotoSize[] = []) {
  return sizes.filter(size => isCdnUrl(size.url))
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

/** Use only the CDN variants actually returned by VK. The largest photo is reserved for the viewer. */
export function vkPhotoPreview(sizes: VkPhotoSize[] = [], maxEdge = 1080, thumb?: string): VkPhotoPreview | null {
  const original = vkPhotoOriginal(sizes);
  const ratio = original && original.width > 0 && original.height > 0 ? original.width / original.height : null;
  const candidates = sizes.filter(size =>
    isCdnUrl(size.url) && size.url !== original?.url &&
    (!original || size.width * size.height < original.width * original.height) &&
    Number.isSafeInteger(size.width) && Number.isSafeInteger(size.height) &&
    size.width > 0 && size.height > 0 && Math.max(size.width, size.height) <= maxEdge &&
    (ratio === null || Math.abs(size.width / size.height / ratio - 1) < 0.1),
  ).sort((a, b) => a.width - b.width);
  // VK sometimes returns several versions with identical width descriptors.
  const byWidth = new Map(candidates.map(size => [size.width, size]));
  const variants = [...byWidth.values()];
  if (variants.length) {
    return {
      url: variants[variants.length - 1].url,
      srcSet: variants.map(size => `${size.url} ${size.width}w`).join(", "),
      ...(variants.length > 1 ? { fallbackUrl: variants[variants.length - 2].url } : {}),
    };
  }
  if (isCdnUrl(thumb) && thumb !== original?.url) return { url: thumb };
  return null;
}
