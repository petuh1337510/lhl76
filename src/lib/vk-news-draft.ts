function prefix(text: string, limit: number) {
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const head = chars.slice(0, limit).join("");
  return (/\s/u.test(chars[limit]) ? head : head.replace(/\s+\S*$/u, "")).trimEnd();
}
export function prepareText(input: string, links: string[]) {
  const mentions: Record<string, string> = Object.create(null);
  const text = input
    .replace(/\r/g, "")
    .trim()
    .replace(/(?:^|\s)(?:#[\p{L}\p{N}_]+(?:\s+|$))+$/u, "")
    .trim()
    .replace(/\[((?:club|id|public|event)\d+)\|([^\]\n]+)\]/gu, (_, target, label) => {
      mentions[label] = target;
      return label;
    });
  const first = text.split("\n", 1)[0].trim();
  const title =
    Array.from(first).length <= 120 ? first : prefix(first.match(/^.*?[.!?…](?=\s|$)/u)?.[0] ?? first, 120);
  const rest = [text.slice(title.length).trim(), ...links].filter(Boolean).join("\n\n");
  const excerpt = prefix(rest, 250);
  const body = rest.slice(excerpt.length).trim();
  return {
    mentions,
    draft: {
      title,
      excerpt,
      body,
      category: "Новости",
      status: "DRAFT" as const,
      imageUrl: "",
      videoUrl: "",
      gallery: [] as string[],
    },
  };
}
