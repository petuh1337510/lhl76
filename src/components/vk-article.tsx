import { mentionHref, type Mention } from "@/lib/vk-news-draft";
import { safeEditorialUrl } from "@/lib/editorial-url";

function trimLink(token: string) {
  let excess = 0;
  for (const char of token) {
    if (char === ")") excess++;
    if (char === "(") excess--;
  }
  let end = token.length;
  while (end > 0) {
    const last = token[end - 1];
    if (last === ")" && excess > 0) excess--;
    else if (!".,!?»;:".includes(last)) break;
    end--;
  }
  return token.slice(0, end);
}

export function articleText(text: string, mentions: unknown, field: Mention["field"]) {
  const spans: { start: number; label: string; href: string }[] = [];
  for (const m of (Array.isArray(mentions) ? mentions : []) as Mention[]) {
    if (m.field !== field || !m.label || typeof m.target !== "string") continue;
    const href = mentionHref(m.target);
    if (!href) continue;
    let start = text.indexOf(m.label);
    for (let i = 0; i < m.occurrence && start >= 0; i++) start = text.indexOf(m.label, start + m.label.length);
    if (start >= 0) spans.push({ start, label: m.label, href });
  }
  for (const match of text.matchAll(/https:\/\/[^\s<>"']+/gi)) {
    const label = trimLink(match[0]);
    if (safeEditorialUrl(label)) spans.push({ start: match.index, label, href: label });
  }
  let cursor = 0;
  const nodes = [];
  for (const { start, label, href } of spans.sort((a, b) => a.start - b.start)) {
    if (start < cursor) continue;
    nodes.push(
      text.slice(cursor, start),
      <a key={start} href={href} target="_blank" rel="noreferrer">
        {label}
      </a>,
    );
    cursor = start + label.length;
  }
  return (
    <span style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>
      {nodes}
      {text.slice(cursor)}
    </span>
  );
}
export function VkSource({ source }: { source: string }) {
  return (
    <div className="shell">
      <a
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 10,
          color: "#075da9",
          fontWeight: 650,
          paddingBlock: 20,
        }}
        href={"https://vk.ru/wall" + source}
        target="_blank"
        rel="noreferrer"
      >
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
          <rect width="24" height="24" rx="7" fill="#0077ff" />
          <path
            fill="white"
            d="M3 7h3c.3 4 2.4 6 3.9 6.4V7h2.8v3.7c1.6-.2 3.3-1.9 3.9-3.7h3c-.5 2.3-2.5 4-3.8 4.7 1.4.5 3.7 2.2 4.4 5.3H17c-.6-1.9-2.2-3.5-4.3-3.7V17C6.5 17 3.3 12.8 3 7Z"
          />
        </svg>
        Открыть публикацию ВКонтакте
      </a>
    </div>
  );
}
