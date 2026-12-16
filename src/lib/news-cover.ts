import { vkNewsVideo } from "./news-video";
import { getVkNewsPreview } from "./vk-news-video";

type CoverChoice = {
  imageUrl?: string | null;
  videoUrl?: string | null;
  coverRemoved?: boolean;
  thumbnail?: string | null;
};
export async function resolveNewsCover({ imageUrl, videoUrl, coverRemoved, thumbnail }: CoverChoice) {
  if (coverRemoved) return null;
  if (imageUrl) return imageUrl;
  if (!videoUrl || !vkNewsVideo(videoUrl)) return null;
  return thumbnail || (await getVkNewsPreview(videoUrl))?.thumbnail || null;
}
