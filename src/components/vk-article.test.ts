import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { articleText } from "./vk-article";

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
