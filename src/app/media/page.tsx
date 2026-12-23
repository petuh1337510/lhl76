import { AlbumCatalogue } from "./album-catalogue";

import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-header";
import { getPublicMediaAlbums } from "@/lib/public-media";

export const dynamic = "force-dynamic";

export default async function MediaPage() {
  const albums = await getPublicMediaAlbums();
  return <>
    <PublicSiteHeader />
    <main className="publicMedia">
      <section className="mediaHero"><div className="shell"><span>ЛХЛ-76 · ФОТО</span><h1>ФОТО</h1><p>Матчи, турниры и жизнь хоккейного сообщества в фотографиях.</p></div></section>
      <AlbumCatalogue albums={albums.map(({ eventDate, ...album }) => ({
        ...album, dateLabel: eventDate?.toLocaleDateString("ru-RU") ?? null,
      }))} />
    </main>
    <PublicSiteFooter />
  </>;
}
import {pageMetadata} from '@/lib/seo';
export const metadata=pageMetadata('Фото','Фотографии матчей, турниров и событий ЛХЛ-76.','/media');
