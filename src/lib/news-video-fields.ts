import { newsVideoSource, vkNewsVideo } from "./news-video";

export function newsVideoFields(primary: string | null, additional: unknown = []) {
  if (primary && !newsVideoSource(primary)) return null;
  if (!Array.isArray(additional) || additional.length > 50 || additional.some((src) => !vkNewsVideo(src)))
    return null;
  const [videoUrl, ...extraVideos] = [primary, ...additional].filter((src): src is string => Boolean(src));
  return { videoUrl: videoUrl || null, extraVideos };
}
