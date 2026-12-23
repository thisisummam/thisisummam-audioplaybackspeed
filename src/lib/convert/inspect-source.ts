export type SourceInspection = {
  guessedWidth: number | null;
  guessedHeight: number | null;
  infinite: boolean;
  durationsMs: number[];
  hasRaf: boolean;
  hasCanvas: boolean;
  hasWorker: boolean;
  hasRandom: boolean;
  relativeAssets: string[];
};

const TIME_RE = /(\d+(?:\.\d+)?)(ms|s)/gi;

function parseTimeList(raw: string): number[] {
  const out: number[] = [];
  for (const match of raw.matchAll(TIME_RE)) {
    const value = Number(match[1]);
    if (!Number.isFinite(value)) continue;
    out.push(match[2].toLowerCase() === "ms" ? value : value * 1000);
  }
  return out;
}

export function inspectSource(html: string): SourceInspection {
  const durationsMs: number[] = [];
  for (const match of html.matchAll(/animation-duration\s*:\s*([^;}{]+)/gi)) {
    durationsMs.push(...parseTimeList(match[1] ?? ""));
  }
  for (const match of html.matchAll(/transition-duration\s*:\s*([^;}{]+)/gi)) {
    durationsMs.push(...parseTimeList(match[1] ?? ""));
  }

  const infinite =
    /animation-iteration-count\s*:\s*[^;}{]*infinite/i.test(html) ||
    /animation\s*:[^;}{]*\binfinite\b/i.test(html);

  let guessedWidth: number | null = null;
  let guessedHeight: number | null = null;
  const block =
    html.match(/(?:html\s*,\s*body|body\s*,\s*html)[^{]*\{[^}]*\}/i)?.[0] ||
    html.match(/body[^{]*\{[^}]*\}/i)?.[0] ||
    "";
  const widthMatch = /width\s*:\s*(\d+(?:\.\d+)?)px/i.exec(block);
  const heightMatch = /height\s*:\s*(\d+(?:\.\d+)?)px/i.exec(block);
  if (widthMatch && heightMatch) {
    guessedWidth = Math.round(Number(widthMatch[1]));
    guessedHeight = Math.round(Number(heightMatch[1]));
  } else {
    const canvas = /<canvas\b[^>]*>/i.exec(html)?.[0] ?? "";
    const cw = /width=["'](\d+)["']/i.exec(canvas);
    const ch = /height=["'](\d+)["']/i.exec(canvas);
    if (cw && ch) {
      guessedWidth = Number(cw[1]);
      guessedHeight = Number(ch[1]);
    }
  }

  const relativeAssets: string[] = [];
  const attrRe = /(?:src|href|poster)\s*=\s*["']([^"']+)["']/gi;
  for (const match of html.matchAll(attrRe)) {
    const value = (match[1] ?? "").trim();
    if (!value || /^(https?:|data:|blob:|mailto:|#|\/\/)/i.test(value)) continue;
    if (value.startsWith("/")) continue;
    relativeAssets.push(value.split("?")[0] ?? value);
  }
  const urlRe = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
  for (const match of html.matchAll(urlRe)) {
    const value = (match[1] ?? "").trim();
    if (!value || /^(https?:|data:|blob:|#|\/\/)/i.test(value)) continue;
    if (value.startsWith("/")) continue;
    relativeAssets.push(value.split("?")[0] ?? value);
  }

  return {
    guessedWidth,
    guessedHeight,
    infinite,
    durationsMs,
    hasRaf: /requestAnimationFrame\s*\(/.test(html),
    hasCanvas: /<canvas\b/i.test(html),
    hasWorker: /\bnew\s+(?:Shared)?Worker\s*\(/.test(html),
    hasRandom: /Math\.random\s*\(/.test(html),
    relativeAssets: [...new Set(relativeAssets)],
  };
}

export function validateHtml(text: string, name: string): string | null {
  if (!name.toLowerCase().endsWith(".html") && !name.toLowerCase().endsWith(".htm")) {
    return "Only .html and .htm files can be converted.";
  }
  if (!text.trim()) return "This HTML file is empty.";
  if (text.length > 20_000_000) {
    return "This HTML file is too large to render safely in the browser.";
  }
  if (!/<[a-z!/]/i.test(text)) return "This file does not look like HTML.";
  return null;
}
