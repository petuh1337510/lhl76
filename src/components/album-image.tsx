"use client";
import Image from "next/image";
import { useState } from "react";
import { localMediaUrl } from "@/lib/local-media";

/** VK files go straight to the visitor, bypassing both image proxies and disk caches. */
export function AlbumImage({ src, alt, direct = false, eager = false, retry = true, srcSet, sizes, fallbackSrc }: { src: string; alt: string; direct?: boolean; eager?: boolean; retry?: boolean; srcSet?: string; sizes?: string; fallbackSrc?: string }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const failed = failedSource === src;
  const [attempt, setAttempt] = useState(0);
  const [alternate, setAlternate] = useState<{ source: string; url: string } | null>(null);
  const alternateUrl = alternate?.source === src ? alternate.url : undefined;
  if (failed) return <div role="status" className="albumImageError"><p>Фотография временно недоступна</p>{retry ? <button type="button" onClick={event => { event.preventDefault(); event.stopPropagation(); setAttempt(attempt + 1); setFailedSource(null); setAlternate(null); }}>Повторить</button> : null}</div>;
  if (direct) {
    // eslint-disable-next-line @next/next/no-img-element -- VK supplies signed CDN URLs and their responsive variants.
    return <img key={`${alternateUrl ?? src}-${attempt}`} src={alternateUrl ?? src} srcSet={alternateUrl ? undefined : srcSet} sizes={alternateUrl ? undefined : sizes} alt={alt} width={1600} height={1100} loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={event => {
      if (!alternateUrl && srcSet && fallbackSrc) {
        const url = event.currentTarget.currentSrc === src ? fallbackSrc : src;
        if (url !== event.currentTarget.currentSrc) {
          setAlternate({ source: src, url });
          return;
        }
      }
      setFailedSource(src);
    }} />;
  }
  return <Image key={`${src}-${attempt}`} src={localMediaUrl(src)} alt={alt} width={1600} height={1100} unoptimized loading={eager ? "eager" : "lazy"} onError={() => setFailedSource(src)} />;
}
