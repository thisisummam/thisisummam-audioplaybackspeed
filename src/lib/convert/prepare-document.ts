import { inspectSource } from "@/lib/convert/inspect-source";

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' http: https: blob: data:",
  "style-src 'unsafe-inline' http: https: data:",
  "img-src http: https: data: blob:",
  "font-src http: https: data: blob:",
  "media-src http: https: data: blob:",
  "connect-src http: https: data: blob:",
  "worker-src blob: http: https:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function normalizeKey(value: string): string {
  return value.replace(/^\.?\//, "").replace(/\\/g, "/").split("?")[0]?.trim() ?? "";
}

function wrapFragment(html: string): string {
  const trimmed = html.trim();
  if (/^<!doctype html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) return trimmed;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${trimmed}</body></html>`;
}

export async function buildSrcdoc(opts: {
  html: string;
  mode: "live" | "capture";
  token: string;
  assets: File[];
}): Promise<{ srcdoc: string; missing: string[] }> {
  const map = new Map<string, string>();
  for (const file of opts.assets) {
    const url = await fileToDataUrl(file);
    const rel = normalizeKey(file.webkitRelativePath || file.name);
    const base = normalizeKey(file.name);
    map.set(rel, url);
    map.set(base, url);
  }

  const doc = new DOMParser().parseFromString(wrapFragment(opts.html), "text/html");
  const missing = new Set<string>();

  const rewrite = (raw: string): string => {
    const value = raw.trim();
    if (!value || /^(https?:|data:|blob:|mailto:|#|javascript:|\/\/)/i.test(value)) return value;
    if (value.startsWith("/")) return value;
    const key = normalizeKey(value);
    const base = key.split("/").pop() ?? key;
    const hit = map.get(key) || (base ? map.get(base) : undefined);
    if (!hit) missing.add(key);
    return hit || value;
  };

  const rewriteSrcset = (raw: string): string =>
    raw
      .split(",")
      .map((part) => {
        const bits = part.trim().split(/\s+/);
        if (!bits[0]) return part;
        bits[0] = rewrite(bits[0]);
        return bits.join(" ");
      })
      .join(", ");

  for (const el of doc.querySelectorAll("[src],[href],[poster]")) {
    for (const attr of ["src", "href", "poster"] as const) {
      const current = el.getAttribute(attr);
      if (current) el.setAttribute(attr, rewrite(current));
    }
    const srcset = el.getAttribute("srcset");
    if (srcset) el.setAttribute("srcset", rewriteSrcset(srcset));
  }

  for (const styleEl of doc.querySelectorAll("style")) {
    styleEl.textContent = (styleEl.textContent ?? "").replace(
      /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
      (_all, quote: string, url: string) => `url(${quote}${rewrite(url)}${quote})`,
    );
  }

  const inspection = inspectSource(opts.html);
  const origin =
    typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : "";
  const script = doc.createElement("script");
  script.src = origin ? new URL("/htmltomp4/capture/runtime.js", origin).href : "/htmltomp4/capture/runtime.js";
  script.dataset.token = opts.token;
  script.dataset.mode = opts.mode;
  script.dataset.snapdomUrl = origin
    ? new URL("/htmltomp4/vendor/snapdom.mjs", origin).href
    : "/htmltomp4/vendor/snapdom.mjs";
  if (inspection.guessedWidth && inspection.guessedHeight) {
    script.dataset.hintW = String(inspection.guessedWidth);
    script.dataset.hintH = String(inspection.guessedHeight);
  }

  const csp = doc.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", CSP);
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");

  doc.head.insertBefore(script, doc.head.firstChild);
  doc.head.insertBefore(csp, doc.head.firstChild);
  doc.head.insertBefore(charset, doc.head.firstChild);

  const listed = [...missing];
  return {
    srcdoc: `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`,
    missing: listed,
  };
}
