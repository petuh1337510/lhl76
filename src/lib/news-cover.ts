import { vkNewsVideo } from "./news-video";
import { getVkNewsPreview } from "./vk-news-video";
import { remoteImageUrl } from "./remote-image-policy";

type CoverChoice = {
  imageUrl?: string | null;
  videoUrl?: string | null;
  coverRemoved?: boolean;
  coverMode?: string | null;
  thumbnail?: string | null;
};
export async function resolveNewsCover({ imageUrl, videoUrl, coverRemoved, coverMode, thumbnail }: CoverChoice) {
  if (coverRemoved || (!imageUrl && coverMode === "removed")) return { imageUrl: null, coverMode: "removed" };
  if (imageUrl) {
    const preview = coverMode === "video" && vkNewsVideo(videoUrl) && remoteImageUrl(imageUrl);
    return { imageUrl, coverMode: preview ? "video" : "image" };
  }
  if (!videoUrl || !vkNewsVideo(videoUrl)) return { imageUrl: null, coverMode: null };
  return { imageUrl: thumbnail || (await getVkNewsPreview(videoUrl))?.thumbnail || null, coverMode: "video" };
}
