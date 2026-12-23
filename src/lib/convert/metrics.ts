import type { AspectId, Fps, QualityId, ResolutionId } from "@/lib/convert/types";

export const MIN_DURATION = 1;
export const MAX_DURATION = 60;
export const DEFAULT_DURATION = 30;
export const DEFAULT_FPS: Fps = 60;
export const DEFAULT_QUALITY: QualityId = "balanced";

export function clampDuration(value: number): { value: number; clamped: boolean } {
  if (!Number.isFinite(value)) return { value: DEFAULT_DURATION, clamped: false };
  const rounded = Math.round(value);
  if (rounded > MAX_DURATION) return { value: MAX_DURATION, clamped: true };
  if (rounded < MIN_DURATION) return { value: MIN_DURATION, clamped: true };
  return { value: rounded, clamped: false };
}

export function frameCount(duration: number, fps: number): number {
  return Math.round(duration) * fps;
}

export function evenUp(value: number): number {
  const rounded = Math.max(2, Math.ceil(value));
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

const NAMED_ASPECTS: Record<Exclude<AspectId, "original" | "custom">, [number, number]> = {
  "16:9": [16, 9],
  "9:16": [9, 16],
  "1:1": [1, 1],
  "4:5": [4, 5],
  "3:4": [3, 4],
  "4:3": [4, 3],
};

export function aspectLabel(width: number, height: number): string {
  if (width <= 0 || height <= 0) return "Unknown";
  const ratio = width / height;
  const presets: [string, number][] = [
    ["16:9", 16 / 9],
    ["9:16", 9 / 16],
    ["1:1", 1],
    ["4:5", 4 / 5],
    ["3:4", 3 / 4],
    ["4:3", 4 / 3],
    ["3:2", 3 / 2],
    ["2:3", 2 / 3],
    ["21:9", 21 / 9],
  ];
  for (const [label, value] of presets) {
    if (Math.abs(ratio - value) / value < 0.025) return label;
  }
  const g = gcd(width, height);
  return `${Math.round(width / g)}:${Math.round(height / g)}`;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export type OutputGeometry = {
  width: number;
  height: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
  scaled: boolean;
  letterboxed: boolean;
  codecPadded: boolean;
};

export function computeOutputSize(opts: {
  srcWidth: number;
  srcHeight: number;
  resolution: ResolutionId;
  aspect: AspectId;
  customWidth: number;
  customHeight: number;
}): OutputGeometry {
  const srcW = Math.max(2, Math.round(opts.srcWidth));
  const srcH = Math.max(2, Math.round(opts.srcHeight));

  let boxW = srcW;
  let boxH = srcH;
  if (opts.resolution !== "original") {
    const target = opts.resolution === "720" ? 720 : 1080;
    const scale = target / Math.min(srcW, srcH);
    boxW = Math.max(2, Math.round(srcW * scale));
    boxH = Math.max(2, Math.round(srcH * scale));
  }

  let frameW = boxW;
  let frameH = boxH;
  if (opts.aspect === "custom") {
    frameW = Math.max(16, Math.round(opts.customWidth) || boxW);
    frameH = Math.max(16, Math.round(opts.customHeight) || boxH);
  } else if (opts.aspect !== "original") {
    const [aw, ah] = NAMED_ASPECTS[opts.aspect];
    const targetAspect = aw / ah;
    const boxAspect = boxW / boxH;
    if (boxAspect > targetAspect) {
      frameW = boxW;
      frameH = Math.max(2, Math.round(boxW / targetAspect));
    } else {
      frameH = boxH;
      frameW = Math.max(2, Math.round(boxH * targetAspect));
    }
  }

  const naturalW = frameW;
  const naturalH = frameH;
  const width = evenUp(frameW);
  const height = evenUp(frameH);
  const codecPadded = width !== naturalW || height !== naturalH;

  let drawW = boxW;
  let drawH = boxH;
  if (boxW > width || boxH > height) {
    const contain = Math.min(width / boxW, height / boxH);
    drawW = boxW * contain;
    drawH = boxH * contain;
  }
  const drawX = (width - drawW) / 2;
  const drawY = (height - drawH) / 2;
  const scaled = Math.abs(drawW - srcW) > 1.5 || Math.abs(drawH - srcH) > 1.5;
  const letterboxed =
    opts.aspect !== "original" &&
    (Math.abs(drawW - width) > 1.5 || Math.abs(drawH - height) > 1.5);

  return { width, height, drawX, drawY, drawW, drawH, scaled, letterboxed, codecPadded };
}

type QualityProfile = {
  bpp60: number;
  bpp30: number;
  min: number;
  max: number;
  crf: number;
};

export const QUALITY_PROFILES: Record<QualityId, QualityProfile> = {
  compact: {
    bpp60: 0.032,
    bpp30: 0.045,
    min: 1_200_000,
    max: 6_000_000,
    crf: 24,
  },
  balanced: {
    // ~5.97 Mbps at 1080p60 -> ~22.0 MiB (23.1 MB) for 30s with container overhead.
    bpp60: 0.048,
    bpp30: 0.068,
    min: 2_000_000,
    max: 10_000_000,
    crf: 21,
  },
  high: {
    // ~12.4 Mbps at 1080p60 (YouTube 1080p60 SDR guideline) -> ~45.8 MiB for 30s.
    bpp60: 0.1,
    bpp30: 0.135,
    min: 4_000_000,
    max: 24_000_000,
    crf: 17,
  },
};

/**
 * Smart VBR H.264 bitrate tuned for HTML/UI/motion graphics animations.
 * Uses lower bits-per-pixel at 60 FPS because inter-frame deltas are smaller.
 * Default "balanced" keeps 30s 1080p 60fps output under 25 MB while staying sharp.
 */
export function qualityBitrate(
  width: number,
  height: number,
  fps: number,
  quality: QualityId = DEFAULT_QUALITY,
): number {
  const profile = QUALITY_PROFILES[quality];
  const bpp = fps >= 50 ? profile.bpp60 : profile.bpp30;
  const bits = width * height * fps * bpp;
  return Math.round(Math.min(profile.max, Math.max(profile.min, bits)));
}

export function estimateBytes(bitrate: number, duration: number): number {
  return Math.round((bitrate / 8) * duration * 1.03);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatElapsed(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const minutes = Math.floor(total / 60);
  const seconds = total - minutes * 60;
  if (minutes <= 0) return `${seconds.toFixed(1)}s`;
  return `${minutes}m ${seconds.toFixed(0).padStart(2, "0")}s`;
}

export function outputName(fileName: string): string {
  const base = fileName.replace(/\.(html?|HTML?)$/, "") || "vanta";
  return `${base}.mp4`;
}
