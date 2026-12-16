"use client";
import { VkFeed } from "./vk-feed";
import styles from "./vk-feed.module.css";
import { NewsVideo } from "@/components/news-video";
import { vkNewsVideo } from "@/lib/news-video";
import { AdminModal } from "../admin-modal";
import { PublicImage } from "@/components/public-image";

import { useEffect, useState } from "react";

type NewsItem = {
  slug:string;
  vkSource:string|null;
  id: string;
  title: string;
  category: string;
  excerpt: string;
  body: string | null;
  imageUrl: string | null;
  coverMode:string|null;
  videoUrl: string | null;
  extraVideos: string[];
  gallery: unknown;
  publishedAt: string | null;
  isPublished: boolean;
};

export type Draft = {
  vkId?: number;
  vkVersion?:string;
  coverRemoved?:boolean;
  coverMode?:string|null;
  id?: string;
  title: string;
  category: string;
  excerpt: string;
  body: string;
  status: "DRAFT" | "PUBLISHED";
  imageUrl: string;
  videoUrl: string;
  extraVideos?:string[];
  gallery: string[];
};

const emptyDraft: Draft = { title: "", category: "Новости", excerpt: "", body: "", status: "DRAFT", imageUrl: "", videoUrl: "", gallery: [] };
const galleryOf = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export default function NewsAdminPage() {
  const [vk,setVk]=useState(false);
  const [publishing,setPublishing]=useState(false);
  const [items, setItems] = useState<NewsItem[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState("");
  const [error, setError] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewNotice, setPreviewNotice] = useState("");

  const load = async () => {
    const response=await fetch("/api/admin/news",{cache:"no-store"});
    if(!response.ok) throw Error("Не удалось загрузить новости");
    const {items:rows}:{items:NewsItem[]}=await response.json();
    setItems(rows);
    return rows;
  };
  useEffect(() => { load().catch(() => setError("Не удалось загрузить новости")); }, []);

  const edit = (item: NewsItem) => setDraft({
    id: item.id,
    title: item.title,
    category: item.category,
    excerpt: item.excerpt,
    body: item.body ?? "",
    status: item.isPublished ? "PUBLISHED" : "DRAFT",
    imageUrl: item.imageUrl ?? "",
    coverMode:item.coverMode,coverRemoved:item.coverMode==="removed",
    videoUrl: item.videoUrl ?? "", extraVideos:item.extraVideos,
    gallery: galleryOf(item.gallery),
  });

  const editLinked = async (id:string) => {
    setError(""); setPreviewNotice("");
    try {
      const current=(await load()).find(n=>n.id===id);
      if(!current) throw Error("Новость не найдена. Обновите ленту.");
      edit(current);
    } catch {setError("Не удалось открыть новость. Обновите ленту.");}
  };

  const changeVideo = (current:Draft,videoUrl:string):Draft=>({
    ...current,videoUrl,
    imageUrl:current.coverMode==="video"&&current.videoUrl!==videoUrl?"":current.imageUrl
  });

  const upload = async (file: File, target: "cover" | "video" | "gallery") => {
    setUploading(target); setError("");
    try {
      const form = new FormData(); form.append("file", file); form.append("kind", "news");
      const response = await fetch("/api/admin/upload", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось загрузить файл");
      setDraft((current) => current ? target === "cover" ? { ...current, imageUrl: result.url,coverRemoved:false,coverMode:"image" } : target === "video" ? changeVideo(current,result.url) : { ...current, gallery: [...current.gallery, result.url] } : current);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось загрузить файл"); }
    finally { setUploading(""); }
  };

  const previewVk = async () => {
    if (!draft || previewBusy) return;
    const source = draft.videoUrl;
    setPreviewBusy(true); setPreviewNotice("");
    try {
      const response = await fetch(`/api/public/news-video?url=${encodeURIComponent(source)}`, { signal: AbortSignal.timeout(8000) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Не удалось получить превью VK");
      setDraft(current => current?.videoUrl === source && !current.imageUrl && result.thumbnail ? { ...current, imageUrl:result.thumbnail,coverMode:"video",coverRemoved:false } : current);
      setPreviewNotice(result.thumbnail ? "Плеер доступен. Обложка получена; свою обложку сохраняем." : "Плеер доступен. Обложку загрузите вручную.");
    } catch (reason) { setPreviewNotice(reason instanceof Error ? reason.message : "VK временно недоступен"); }
    finally { setPreviewBusy(false); }
  };

  const uploadGallery = async (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) await upload(file, "gallery");
  };

  const save = async () => {
    if (!draft) return;
    if (!draft.title.trim() || !draft.excerpt.trim()) return setError("Заполните заголовок и короткий анонс");
    setSaving(true); setError("");
    try {
      const response = await fetch(draft.vkId ? "/api/admin/news/vk":"/api/admin/news", { method: draft.id ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft.vkId?{id:draft.vkId,version:draft.vkVersion,draft}:draft) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Не удалось сохранить новость");
      if(draft.vkId && response.status===200) {
        await load();
        return setError("Запись уже импортирована. Изменения не применены. Откройте сохранённую новость из ленты.");
      }
      setDraft(null); await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось сохранить новость"); }
    finally { setSaving(false); }
  };

  const toggle = async (item: NewsItem) => {
    const response = await fetch("/api/admin/news", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id, isPublished: !item.isPublished }) });
    if (!response.ok) {setError((await response.json()).error || "Не удалось изменить статус");return;}
    setError(""); await load();
  };

  return <main className="adminShell adminNews"><section className="adminContent divisionPage">
    <div className="competitionHead newsAdminHeading"><div><h1>Новости</h1><p>На сайте видны только опубликованные новости.</p></div><button disabled={publishing} onClick={() => setDraft({ ...emptyDraft })}>+ Создать новость</button></div>
    <div className={styles.tabs}><button disabled={publishing} aria-pressed={!vk} onClick={()=>setVk(false)}>Новости сайта</button><button aria-pressed={vk} onClick={()=>setVk(true)}>Лента ВК</button></div>
    {error && !draft ? <p className="formError">{error}</p> : null}

    {draft && <AdminModal title={draft.id ? "Редактировать новость" : "Новая новость"} onClose={() => setDraft(null)} wide><section className="newsEditor">
      <header><div><span>{draft.id ? "РЕДАКТИРОВАНИЕ" : "НОВАЯ ПУБЛИКАЦИЯ"}</span><h2>{draft.title || "Без названия"}</h2></div><button onClick={() => setDraft(null)}>Закрыть ×</button></header>
      {error&&<p role="alert" className="formError">{error}</p>}
      <div className="newsEditorGrid"><div className="newsEditorFields">
        <label>Заголовок<input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="Например: Старт нового сезона ЛХЛ-76" /></label>
        <div><label>Категория<select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value })}><option>Новости</option><option>Матчи</option><option>Лига</option><option>Сообщество</option></select></label><label>Статус<select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as Draft["status"] })}><option value="DRAFT">Черновик</option><option value="PUBLISHED">Опубликовано</option></select></label></div>
        <label>Короткий анонс<small>Показывается на карточке новости на главной.</small><textarea className="newsExcerpt" value={draft.excerpt} onChange={(event) => setDraft({ ...draft, excerpt: event.target.value })} placeholder="Кратко расскажи, о чём материал — 1–3 предложения." /></label>
        <label>Полный текст новости<small>Основной текст публикации. Абзацы сохраняются.</small><textarea className="newsBody" value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} placeholder="Напиши полный текст новости…" /></label>
      </div><aside className="newsMediaPanel">
        <section><h3>Обложка</h3><p>Главное изображение карточки и страницы новости.</p>{draft.imageUrl ? <div className="newsMediaPreview"><PublicImage sizes="(max-width: 700px) 90vw, 320px" direct={Boolean(draft.vkId||vkNewsVideo(draft.videoUrl))} src={draft.imageUrl} alt="Обложка"/><button onClick={() => setDraft({ ...draft, imageUrl: "",coverRemoved:true,coverMode:"removed" })}>Удалить</button></div> : null}<label className="newsFileButton">{uploading === "cover" ? "Загружаю…" : "Загрузить обложку"}<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => event.target.files?.[0] && upload(event.target.files[0], "cover")}/></label></section>
        <section><h3>Фотографии в новости</h3><p>Можно выбрать несколько изображений.</p><div className="newsGalleryPreview">{draft.gallery.map((url, index) => <div key={`${url}-${index}`}><PublicImage sizes="(max-width: 700px) 90vw, 320px" direct={Boolean(draft.vkId)} src={url} alt=""/><button onClick={() => setDraft({ ...draft, gallery: draft.gallery.filter((_, item) => item !== index) })}>×</button></div>)}</div><label className="newsFileButton">{uploading === "gallery" ? "Загружаю…" : "+ Добавить фотографии"}<input type="file" multiple accept="image/jpeg,image/png,image/webp,image/gif" onChange={(event) => uploadGallery(event.target.files)}/></label></section>
        <section><h3>Видео</h3><p>Вставьте ссылку на клип VK — видео останется в VK. Обложка появится при проверке или сохранении, если доступна. Также поддерживаются YouTube, Rutube и файлы до 150 МБ.</p>{draft.videoUrl && draft.videoUrl.startsWith("/uploads/") ? <video className="newsVideoPreview" src={draft.videoUrl} controls /> : null}<input value={draft.videoUrl} onChange={(event) => { setDraft(changeVideo(draft,event.target.value)); setPreviewNotice(""); }} aria-label="Ссылка на видео" placeholder="https://vk.ru/clip-…"/>{vkNewsVideo(draft.videoUrl) ? <><button type="button" disabled={previewBusy} onClick={previewVk}>{previewBusy ? "Проверяю VK…" : "Проверить VK и получить обложку"}</button>{previewNotice ? <p role="status">{previewNotice}</p> : null}<NewsVideo key={draft.videoUrl} source={draft.videoUrl} title={draft.title || "Клип VK"} poster={draft.imageUrl} /></> : null}<label className="newsFileButton secondary">{uploading === "video" ? "Загружаю…" : "Загрузить видеофайл"}<input type="file" accept="video/mp4,video/webm,video/quicktime" onChange={(event) => event.target.files?.[0] && upload(event.target.files[0], "video")}/></label>{draft.videoUrl ? <button className="newsRemoveMedia" onClick={() => setDraft(changeVideo(draft,""))}>Убрать видео</button> : null}
        {draft.extraVideos?.map((src,i)=><div key={src+i}>
          <NewsVideo source={src} title={"Видео "+(i+2)}/>
          <button type="button" className="newsRemoveMedia" onClick={()=>setDraft({...draft,extraVideos:draft.extraVideos?.filter((_,j)=>i!==j)})}>Убрать видео {i+2}</button>
        </div>)}</section>
      </aside></div>
      <footer><button onClick={() => setDraft(null)}>Отмена</button><button disabled={saving || previewBusy || Boolean(uploading)} onClick={save}>{saving ? "СОХРАНЯЮ…" : draft.status === "PUBLISHED" ? "СОХРАНИТЬ И ОПУБЛИКОВАТЬ" : "СОХРАНИТЬ ЧЕРНОВИК"}</button></footer>
    </section></AdminModal>}

    {vk ? <VkFeed prepare={next=>{setError("");setPreviewNotice("");setDraft(next)}} refresh={load} items={items} edit={editLinked} saving={publishing} setSaving={setPublishing}/> : <section className="newsAdminList"><header><span>ПУБЛИКАЦИИ</span><small>{items.length} материалов</small></header>{items.length ? items.map((item) => <article key={item.id}>{item.imageUrl ? <div className="newsThumb hasImage"><PublicImage sizes="(max-width: 700px) 90vw, 320px" direct={Boolean(vkNewsVideo(item.videoUrl))} src={item.imageUrl} alt=""/></div> : <div className="newsThumb">ЛХЛ<br/>76</div>}<div><em>{item.category}</em><h3>{item.title}</h3><p>{item.excerpt}</p><small>{item.body ? "Полный текст" : "Только анонс"}{item.videoUrl ? " · Видео" : ""}{galleryOf(item.gallery).length ? ` · Фото: ${galleryOf(item.gallery).length}` : ""}</small></div><time>{item.publishedAt ? new Date(item.publishedAt).toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"}) : "Не опубликована"}</time><span className={item.isPublished ? "published" : "draft"}>{item.isPublished ? "Опубликовано" : "Черновик"}</span><div className="newsRowActions"><button onClick={() => edit(item)}>Редактировать</button><button onClick={() => toggle(item)}>{item.isPublished ? "Снять" : "Опубликовать"}</button></div></article>) : <p className="registryEmpty">Новостей пока нет.</p>}</section>}
  </section></main>;
}
