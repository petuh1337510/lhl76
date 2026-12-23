import type { ImageProps } from "next/image";
import { PublicImage } from "./public-image";

type PlayerPortraitProps = Omit<ImageProps, "src" | "unoptimized"> & {
  src?: string | null;
  skeleton?: boolean;
};

/** Use the prepared player asset directly, with the shared media URL and error fallback. */
export function PlayerPortrait({ src, width = 240, height = 320, ...props }: PlayerPortraitProps) {
  return <PublicImage {...props} src={src || "/images/player-placeholder.svg"} width={width} height={height} unoptimized />;
}
