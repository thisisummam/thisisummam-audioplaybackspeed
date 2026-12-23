import { ArrayBufferTarget, Muxer } from "mp4-muxer";

type StartMessage = {
  type: "start";
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  codec: string;
  hardwareAcceleration: "prefer-hardware" | "prefer-software";
  bitrateMode: "variable" | "constant";
  background: string;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
};

type FrameMessage = { type: "frame"; bitmap: ImageBitmap; index: number };
type InMessage = StartMessage | FrameMessage | { type: "finish" } | { type: "cancel" };

type Scope = {
  onmessage: ((event: MessageEvent<InMessage>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

const scope = globalThis as unknown as Scope;

let encoder: VideoEncoder | null = null;
let muxer: Muxer<ArrayBufferTarget> | null = null;
let target: ArrayBufferTarget | null = null;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let fps = 60;
let width = 0;
let height = 0;
let background = "#000000";
let drawX = 0;
let drawY = 0;
let drawW = 0;
let drawH = 0;
let closed = false;
let frames = 0;

function fail(message: string) {
  scope.postMessage({ type: "error", message });
}

function needsComposite(bitmap: ImageBitmap): boolean {
  return !(
    bitmap.width === width &&
    bitmap.height === height &&
    Math.abs(drawX) < 0.5 &&
    Math.abs(drawY) < 0.5 &&
    Math.abs(drawW - width) < 0.5 &&
    Math.abs(drawH - height) < 0.5
  );
}

function frameFromBitmap(bitmap: ImageBitmap, index: number): VideoFrame {
  const duration = Math.round(1_000_000 / fps);
  const timestamp = Math.round((index * 1_000_000) / fps);
  if (!needsComposite(bitmap) || typeof OffscreenCanvas === "undefined") {
    const frame = new VideoFrame(bitmap, { timestamp, duration });
    bitmap.close();
    return frame;
  }
  if (!canvas || !ctx) {
    canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Could not create an OffscreenCanvas for encoding.");
    ctx = context;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, drawX, drawY, drawW, drawH);
  bitmap.close();
  return new VideoFrame(canvas, { timestamp, duration });
}

scope.onmessage = async (event: MessageEvent<InMessage>) => {
  const msg = event.data;
  try {
    if (msg.type === "cancel") {
      closed = true;
      try {
        encoder?.close();
      } catch {
        // Already closed.
      }
      encoder = null;
      scope.postMessage({ type: "cancelled" });
      return;
    }

    if (msg.type === "start") {
      fps = msg.fps;
      width = msg.width;
      height = msg.height;
      background = msg.background || "#000000";
      drawX = msg.drawX;
      drawY = msg.drawY;
      drawW = msg.drawW;
      drawH = msg.drawH;
      frames = 0;
      closed = false;
      target = new ArrayBufferTarget();
      muxer = new Muxer({
        target,
        video: {
          codec: "avc",
          width: msg.width,
          height: msg.height,
          frameRate: msg.fps,
        },
        fastStart: "in-memory",
        firstTimestampBehavior: "strict",
      });
      encoder = new VideoEncoder({
        output: (chunk, meta) => {
          muxer?.addVideoChunk(chunk, meta);
        },
        error: (err) => {
          fail(err.message || "The H.264 encoder failed.");
        },
      });
      const config: VideoEncoderConfig = {
        codec: msg.codec,
        width: msg.width,
        height: msg.height,
        bitrate: msg.bitrate,
        framerate: msg.fps,
        hardwareAcceleration: msg.hardwareAcceleration,
        latencyMode: "quality",
        bitrateMode: msg.bitrateMode,
        avc: { format: "avc" },
      };
      encoder.configure(config);
      scope.postMessage({ type: "started" });
      return;
    }

    if (msg.type === "frame") {
      if (!encoder || closed) {
        msg.bitmap.close();
        return;
      }
      const frame = frameFromBitmap(msg.bitmap, msg.index);
      const keyFrame = msg.index % (fps * 2) === 0;
      encoder.encode(frame, { keyFrame });
      frame.close();
      frames += 1;
      while (!closed && encoder.encodeQueueSize > 6) {
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      scope.postMessage({ type: "encoded", frames, queue: encoder.encodeQueueSize });
      return;
    }

    if (msg.type === "finish") {
      if (!encoder || !muxer || !target) throw new Error("The encoder was not started.");
      await encoder.flush();
      muxer.finalize();
      const buffer = target.buffer;
      encoder.close();
      closed = true;
      scope.postMessage({ type: "done", buffer, frames }, [buffer]);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Encoding failed.";
    fail(message);
  }
};
