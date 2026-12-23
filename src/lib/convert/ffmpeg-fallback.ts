import { FFmpeg } from "@ffmpeg/ffmpeg";
import { CancelledError, ConvertError, type QualityId } from "@/lib/convert/types";
import { DEFAULT_QUALITY, QUALITY_PROFILES, type OutputGeometry } from "@/lib/convert/metrics";

const BATCH = 20;

type PushArgs = {
  bitmap: ImageBitmap;
  geometry: OutputGeometry;
  background: string;
  fps: number;
  bitrate: number;
  quality?: QualityId;
  signal: AbortSignal;
  onBatch: (doneFrames: number) => void;
};

export class FfmpegEncoder {
  private ffmpeg: FFmpeg | null = null;
  private logs: string[] = [];
  private batch: Uint8Array[] = [];
  private segIndex = 0;
  private frames = 0;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private args: PushArgs | null = null;

  async start(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new CancelledError();
    const ffmpeg = new FFmpeg();
    ffmpeg.on("log", ({ message }) => {
      if (!message) return;
      this.logs.push(message);
      if (this.logs.length > 40) this.logs.shift();
    });
    const workerURL = new URL("/htmltomp4/vendor/ffmpeg/worker.js", window.location.href).href;
    const coreURL = new URL("/htmltomp4/vendor/ffmpeg-core/ffmpeg-core.js", window.location.href).href;
    const wasmURL = new URL("/htmltomp4/vendor/ffmpeg-core/ffmpeg-core.wasm", window.location.href).href;
    try {
      await ffmpeg.load(
        { classWorkerURL: workerURL, coreURL, wasmURL },
        { signal },
      );
    } catch (err) {
      if (signal.aborted) throw new CancelledError();
      throw new ConvertError(
        `The FFmpeg fallback could not start. ${err instanceof Error ? err.message : ""}`.trim(),
        "ffmpeg",
      );
    }
    this.ffmpeg = ffmpeg;
  }

  async push(args: PushArgs): Promise<void> {
    this.args = args;
    if (args.signal.aborted) throw new CancelledError();
    const png = await bitmapToPng(this.drawing(), args);
    args.bitmap.close();
    this.batch.push(png);
    this.frames += 1;
    if (this.batch.length >= BATCH) await this.flushBatch(false);
  }

  async finish(): Promise<Blob> {
    await this.flushBatch(true);
    const ffmpeg = this.must();
    if (this.segIndex === 0) throw new ConvertError("No frames were encoded.", "ffmpeg");
    const list = Array.from({ length: this.segIndex }, (_, i) => `file 'seg${String(i).padStart(4, "0")}.ts'`).join(
      "\n",
    );
    await ffmpeg.writeFile("list.txt", list);
    const code = await ffmpeg.exec(
      ["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", "out.mp4"],
      1_800_000,
      { signal: this.args?.signal },
    );
    if (this.args?.signal.aborted) throw new CancelledError();
    if (code !== 0) {
      throw new ConvertError(`FFmpeg could not finalize the MP4. ${this.logs.slice(-6).join(" ")}`.trim(), "ffmpeg");
    }
    const data = await ffmpeg.readFile("out.mp4");
    const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(String(data));
    this.dispose();
    return new Blob([bytes], { type: "video/mp4" });
  }

  dispose() {
    try {
      this.ffmpeg?.terminate();
    } catch {
      // Worker already gone.
    }
    this.ffmpeg = null;
    this.batch = [];
    this.canvas = null;
    this.ctx = null;
  }

  private must(): FFmpeg {
    if (!this.ffmpeg) throw new ConvertError("FFmpeg is not loaded.", "ffmpeg");
    return this.ffmpeg;
  }

  private drawing(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    if (this.canvas && this.ctx) return { canvas: this.canvas, ctx: this.ctx };
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new ConvertError("Could not create a canvas for the FFmpeg fallback.", "ffmpeg");
    this.canvas = canvas;
    this.ctx = ctx;
    return { canvas, ctx };
  }

  private async flushBatch(last: boolean) {
    if (!this.batch.length) return;
    const ffmpeg = this.must();
    const signal = this.args?.signal;
    const fps = this.args?.fps ?? 60;
    const quality = this.args?.quality ?? DEFAULT_QUALITY;
    const crf = QUALITY_PROFILES[quality].crf;
    const maxRateK = Math.max(800, Math.round((this.args?.bitrate ?? 6_000_000) / 1000));
    const bufSizeK = maxRateK * 2;
    if (signal?.aborted) throw new CancelledError();
    for (let i = 0; i < this.batch.length; i += 1) {
      const name = `f${String(i).padStart(4, "0")}.png`;
      const bytes = this.batch[i];
      if (!bytes) continue;
      await ffmpeg.writeFile(name, bytes);
    }
    const seg = `seg${String(this.segIndex).padStart(4, "0")}.ts`;
    const code = await ffmpeg.exec(
      [
        "-start_number",
        "0",
        "-framerate",
        String(fps),
        "-i",
        "f%04d.png",
        "-frames:v",
        String(this.batch.length),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-tune",
        "animation",
        "-crf",
        String(crf),
        "-maxrate",
        `${maxRateK}k`,
        "-bufsize",
        `${bufSizeK}k`,
        "-x264-params",
        "aq-mode=3:deblock=-1,-1",
        "-pix_fmt",
        "yuv420p",
        "-r",
        String(fps),
        "-g",
        String(fps * 2),
        "-bf",
        "0",
        "-an",
        seg,
      ],
      1_800_000,
      { signal },
    );
    for (let i = 0; i < this.batch.length; i += 1) {
      try {
        await ffmpeg.deleteFile(`f${String(i).padStart(4, "0")}.png`);
      } catch {
        // Already removed.
      }
    }
    this.batch = [];
    if (signal?.aborted) throw new CancelledError();
    if (code !== 0) {
      throw new ConvertError(
        `FFmpeg failed while encoding frames. ${this.logs.slice(-8).join(" ")}`.trim(),
        "ffmpeg",
      );
    }
    this.segIndex += 1;
    if (!last) this.args?.onBatch(this.frames);
  }
}

async function bitmapToPng(
  drawing: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D },
  args: PushArgs,
): Promise<Uint8Array> {
  const { canvas, ctx } = drawing;
  const { geometry: g, background, bitmap } = args;
  if (canvas.width !== g.width) canvas.width = g.width;
  if (canvas.height !== g.height) canvas.height = g.height;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, g.width, g.height);
  ctx.drawImage(bitmap, g.drawX, g.drawY, g.drawW, g.drawH);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => {
      if (value) resolve(value);
      else reject(new ConvertError("Could not read a captured frame.", "render"));
    }, "image/png");
  });
  return new Uint8Array(await blob.arrayBuffer());
}
