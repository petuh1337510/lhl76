import { NextRequest } from "next/server";

import sharp from "sharp";

import { remoteImageUrl } from "@/lib/remote-image-policy";
export const runtime = "nodejs";
import { downloadRemotePhoto } from "@/lib/remote-photo";
export async function GET(request: NextRequest) {
  const url = remoteImageUrl(request.nextUrl.searchParams.get("url") || "");
  if (!url) return new Response(null, { status: 400 });
  try {
    const bytes = await downloadRemotePhoto(url, request.signal);
    const meta = await sharp(bytes, { limitInputPixels: 40000000 }).metadata();
    const mime: Record<string, string> = {
      jpeg: "image/jpeg",
      png: "image/png",
      gif: "image/gif",
      webp: "image/webp",
    };
    if (!meta.format || !mime[meta.format]) return new Response(null, { status: 415 });
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": mime[meta.format],
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=300",
      },
    });
  } catch (e) {
    return new Response(null, {
      status: request.signal.aborted ? 499 : e instanceof Error && e.message === "Unsafe address" ? 400 : 502,
    });
  }
}
