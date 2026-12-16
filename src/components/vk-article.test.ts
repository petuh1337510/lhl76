import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { prepareText } from "@/lib/vk-news-draft";
import { articleText } from "./vk-article";

it("показывает подписи ссылок ВК, отбрасывает опасные адреса и не смещает упоминания", () => {
  vi.stubGlobal("React", React);
  try {
    const { draft, mentions } = prepareText(
      "Итоги\n[https://example.org/page|протокол матча] и [https://localhost/bad|таблица] от [club12|Танков]",
      [],
    );
    expect(draft.excerpt).toBe("протокол матча и таблица от Танков");
    const html = renderToStaticMarkup(articleText(draft.excerpt, mentions, "excerpt"));
    expect(html).toContain('href="https://example.org/page"');
    expect(html).toContain(">протокол матча</a>");
    expect(html).not.toContain("localhost");
    expect(html).toContain('href="https://vk.ru/club12"');
  } finally {
    vi.unstubAllGlobals();
  }
});
it("сохраняет сбалансированные скобки в адресе и оставляет внешнюю пунктуацию за ссылкой", () => {
  vi.stubGlobal("React", React);
  try {
    const url = "https://example.org/Клуб_(Ярославль)";
    const html = renderToStaticMarkup(articleText("Матч (" + url + ").", [], "body"));
    expect(html).toContain('href="' + url + '"');
    expect(html).toContain("</a>).");
  } finally {
    vi.unstubAllGlobals();
  }
});
