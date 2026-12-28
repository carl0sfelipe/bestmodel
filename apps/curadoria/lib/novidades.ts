// lib/novidades.ts — reads the curator's daily notes
// (data/harvest/novidades/YYYY-MM-DD.md) into sections of items, each with
// the source link the curator put at the end of the line.

export type NovidadeItem = { text: string; url: string | null };
export type NovidadeSection = { title: string; items: NovidadeItem[] };
export type NovidadesDay = { date: string; intro: string; sections: NovidadeSection[] };

const URL_AT_END = /\s*(https?:\/\/\S+?)[).,]*\s*$/;

export function parseNovidades(date: string, markdown: string): NovidadesDay {
  const day: NovidadesDay = { date, intro: "", sections: [] };
  let current: NovidadeSection | null = null;
  for (const raw of markdown.split("\n")) {
    const line = raw.trimEnd();
    if (line.startsWith("# ")) continue;
    if (line.startsWith("## ")) {
      current = { title: line.slice(3).trim(), items: [] };
      day.sections.push(current);
      continue;
    }
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet && current) {
      const match = bullet[1].match(URL_AT_END);
      current.items.push({
        text: match ? bullet[1].slice(0, match.index).trim() : bullet[1].trim(),
        url: match ? match[1] : null,
      });
      continue;
    }
    if (line.trim() && current && current.items.length) {
      // a wrapped bullet: join it to the last item
      const last = current.items[current.items.length - 1];
      const match = line.match(URL_AT_END);
      if (match && !last.url) {
        last.text += " " + line.slice(0, match.index).trim();
        last.url = match[1];
      } else last.text += " " + line.trim();
      continue;
    }
    if (line.trim() && !current) day.intro += (day.intro ? " " : "") + line.trim();
  }
  day.sections = day.sections.filter((section) => section.items.length);
  return day;
}

export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Only http(s) links are ever rendered as links. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}
