"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlbumImage } from "@/components/album-image";
import type { getPublicMediaAlbums } from "@/lib/public-media";
import styles from "./album-viewer.module.css";

type Summary = Awaited<ReturnType<typeof getPublicMediaAlbums>>[number];
type CatalogueItem = Omit<Summary, "eventDate"> & { dateLabel: string | null };
const COVER_BATCH = 11;
const COVER_SIZES = "(max-width: 520px) 90vw, (max-width: 760px) 45vw, (max-width: 1180px) 30vw, 360px";
const FEATURED_SIZES = "(max-width: 760px) 90vw, (max-width: 1180px) 64vw, 740px";

export function AlbumCatalogue({ albums }: { albums: CatalogueItem[] }) {
  const [visible, setVisible] = useState(COVER_BATCH);
  const router = useRouter();

  return <>
    {albums.some(album => album.vkError) && (
      <div className={styles.notice} role="status">
        Не удалось обновить альбомы из VK. Доступны сохранённые сведения.
        <button onClick={() => router.refresh()}>Повторить</button>
      </div>
    )}
    <section className="shell mediaAlbums" aria-label="Фотоальбомы">
      {albums.length ? albums.slice(0, visible).map((album, index) => {
        const cover = index === 0 ? album.featuredCover : album.cover;
        return (
          <Link href={`/media/${album.slug}`} prefetch={false} className={index === 0 ? "featured" : ""} key={album.id}>
            <div>
              {cover ? <AlbumImage retry={false} src={cover.url} srcSet={cover.srcSet} fallbackSrc={cover.fallbackUrl} sizes={index === 0 ? FEATURED_SIZES : COVER_SIZES} alt="" direct={album.direct} /> : <b>ЛХЛ-76</b>}
              <span>{album.photoCount} ФОТО</span>
            </div>
            <time>{album.dateLabel}</time>
            <h2>{album.title}</h2><p>{album.description}</p>
          </Link>
        );
      }) : <div className="publicNewsEmpty"><b>Альбомов пока нет</b><p>Опубликованные фоторепортажи появятся здесь.</p></div>}
    </section>
    {visible < albums.length && (
      <div className={styles.more}>
        <button type="button" onClick={() => setVisible(value => value + 12)}>Показать ещё альбомы ({Math.min(12, albums.length - visible)})</button>
      </div>
    )}
  </>;
}
