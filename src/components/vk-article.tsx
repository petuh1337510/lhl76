import { safeEditorialUrl } from "@/lib/editorial-url";

export function articleText(text: string, mentions: unknown) {
  const names = Object.entries((mentions ?? {}) as Record<string, string>).filter(
    ([label, key]) => label && /^(id|club|public|event)\d+$/.test(key),
  );
  const links = new Map(names);
  const labels = names
    .map(([name]) => name.replace(/[.*+?^$>{}()|[\]\\]/g, "\\$&"))
    .sort((a, b) => b.length - a.length);
  const pattern = new RegExp("(" + ["https://[^\\s<>\"']+", ...labels].join("|") + ")", "gi");
  return (
    <span style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>
      {text.split(pattern).map((part, i) => {
        if (i % 2 === 0) return part;
        const name = links.get(part);
        const label = name ? part : part.replace(/[.,!?)»;:]+$/, "");
        const href = name ? "https://vk.ru/" + name : safeEditorialUrl(label);
        return href ? (
          <span key={i}>
            <a href={href} target="_blank" rel="noreferrer">
              {label}
            </a>
            {part.slice(label.length)}
          </span>
        ) : (
          part
        );
      })}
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
