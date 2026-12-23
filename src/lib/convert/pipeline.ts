import { chooseEncoder, webCodecsAvailable } from "@/lib/convert/codecs";
import { FfmpegEncoder } from "@/lib/convert/ffmpeg-fallback";
import { buildSrcdoc } from "@/lib/convert/prepare-document";
import { inspectSource } from "@/lib/convert/inspect-source";
import {
  computeOutputSize,
  DEFAULT_QUALITY,
  frameCount,
  qualityBitrate,
  type OutputGeometry,
} from "@/lib/convert/metrics";
import {
  CancelledError,
  ConvertError,
  type ConvertResult,
  type Fps,
  type HtmlAnalysis,
  type ProgressUpdate,
  type AspectId,
  type QualityId,
  type ResolutionId,
} from "@/lib/convert/types";

export type ConvertRequest = {
  html: string;
  assets: File[];
  duration: number;
  fps: Fps;
  resolution: ResolutionId;
  quality?: QualityId;
  aspect: AspectId;
  customWidth: number;
  customHeight: number;
  signal: AbortSignal;
  onProgress: (progress: ProgressUpdate) => void;
};

type ReadyMessage = { token: string; type: "ready"; analysis: HtmlAnalysis };
type FrameMessage = { token: string; type: "frame"; index: number; bitmap: ImageBitmap };
type ErrorMessage = { token: string; type: "error"; message: string; index?: number };
type NeedSnapdomMessage = { token: string; type: "need-snapdom" };
type ChildMessage = ReadyMessage | FrameMessage | ErrorMessage | NeedSnapdomMessage;

let snapdomSourcePromise: Promise<string> | null = null;
function loadSnapdomSource(): Promise<string> {
  if (!snapdomSourcePromise) {
    snapdomSourcePromise = fetch("/htmltomp4/vendor/snapdom.mjs")
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Failed to fetch /vendor/snapdom.mjs (HTTP ${res.status}).`);
        }
        return res.text();
      })
      .catch((err) => {
        snapdomSourcePromise = null;
        throw err;
      });
  }
  return snapdomSourcePromise;
}

const FALLBACK_NOTE =
  "Native H.264 encoding is unavailable in this browser. The FFmpeg fallback is slower. Resolution, frame rate, and frame count stay exactly as selected.";

export async function convertHtmlToMp4(request: ConvertRequest): Promise<ConvertResult> {
  const started = performance.now();
  const total = frameCount(request.duration, request.fps);
  const quality = request.quality ?? DEFAULT_QUALITY;
  let engine = "Preparing";
  let frame = 0;
  let encoded = 0;
  let lastEmit = 0;

  const emit = (stage: ProgressUpdate["stage"], detail = "", force = false) => {
    const now = performance.now();
    if (!force && stage === "capturing" && now - lastEmit < 80 && frame !== total) return;
    lastEmit = now;
    request.onProgress({
      stage,
      frame,
      encoded,
      total,
      elapsedMs: now - started,
      engine,
      detail,
    });
  };

  throwIfAborted(request.signal);
  emit("analyzing", "Reading the document.", true);

  const token = crypto.randomUUID();
  const { srcdoc, missing } = await buildSrcdoc({
    html: request.html,
    mode: "capture",
    token,
    assets: request.assets,
  });
  throwIfAborted(request.signal);
  emit("resources", "Loading fonts, images, and the capture runtime.", true);

  const inspection = inspectSource(request.html);
  const session = await openCapture(
    srcdoc,
    token,
    request.signal,
    inspection.guessedWidth ?? 1280,
    inspection.guessedHeight ?? 720,
  );
  try {
    const analysis = session.analysis;
    if (missing.length) {
      analysis.warnings.push(
        `These relative files are not in the upload and cannot be resolved: ${missing.slice(0, 6).join(", ")}. Add them with “Add assets”.`,
      );
    }
    if (analysis.width < 2 || analysis.height < 2) {
      throw new ConvertError(
        "The page rendered at 0×0. Give the HTML a visible width and height, then try again.",
        "render",
      );
    }

    const geometry = computeOutputSize({
      srcWidth: analysis.width,
      srcHeight: analysis.height,
      resolution: request.resolution,
      aspect: request.aspect,
      customWidth: request.customWidth,
      customHeight: request.customHeight,
    });
    const bitrate = qualityBitrate(geometry.width, geometry.height, request.fps, quality);
    emit("preparing", `${geometry.width}×${geometry.height} · ${total.toLocaleString()} frames`, true);

    const choice = webCodecsAvailable()
      ? await chooseEncoder({
          width: geometry.width,
          height: geometry.height,
          fps: request.fps,
          bitrate,
        })
      : null;
    throwIfAborted(request.signal);

    if (choice) {
      engine = choice.engineLabel;
      emit("preparing", choice.note ?? "Starting the H.264 encoder.", true);
      const blob = await encodeWithWebCodecs({
        request,
        session,
        geometry,
        analysis,
        choice,
        total,
        setFrame: (value) => {
          frame = value;
        },
        setEncoded: (value) => {
          encoded = value;
        },
        emit,
      });
      emit("completed", `${total.toLocaleString()} frames encoded.`, true);
      return {
        blob,
        width: geometry.width,
        height: geometry.height,
        frames: total,
        fps: request.fps,
        duration: request.duration,
        engine,
        note: choice.note,
      };
    }

    engine = "FFmpeg fallback";
    emit("preparing", FALLBACK_NOTE, true);
    const blob = await encodeWithFfmpeg({
      request,
      session,
      geometry,
      analysis,
      bitrate,
      quality,
      total,
      setFrame: (value) => {
        frame = value;
      },
      setEncoded: (value) => {
        encoded = value;
      },
      emit,
    });
    emit("completed", `${total.toLocaleString()} frames encoded with FFmpeg.`, true);
    return {
      blob,
      width: geometry.width,
      height: geometry.height,
      frames: total,
      fps: request.fps,
      duration: request.duration,
      engine,
      note: FALLBACK_NOTE,
    };
  } finally {
    session.close();
  }
}

type CaptureSession = {
  analysis: HtmlAnalysis;
  capture: (time: number, index: number) => Promise<ImageBitmap>;
  close: () => void;
};

async function openCapture(
  srcdoc: string,
  token: string,
  signal: AbortSignal,
  initialWidth: number,
  initialHeight: number,
): Promise<CaptureSession> {
  const host = document.createElement("div");
  host.className = "capture-host";
  host.setAttribute("aria-hidden", "true");
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.title = "HTML capture";
  iframe.style.border = "0";
  iframe.style.width = `${initialWidth}px`;
  iframe.style.height = `${initialHeight}px`;
  iframe.width = String(initialWidth);
  iframe.height = String(initialHeight);
  host.appendChild(iframe);
  document.body.appendChild(host);

  let closed = false;
  let resized = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("message", onMessage);
    host.remove();
  };

  const pending = new Map<number, { resolve: (bitmap: ImageBitmap) => void; reject: (err: Error) => void }>();

  let resolveReady: (analysis: HtmlAnalysis) => void = () => {};
  let rejectReady: (err: Error) => void = () => {};
  const ready = new Promise<HtmlAnalysis>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    const data = event.data as ChildMessage | undefined;
    if (!data || data.token !== token) return;
    if (data.type === "need-snapdom") {
      void loadSnapdomSource()
        .then((code) => {
          if (!closed) iframe.contentWindow?.postMessage({ token, type: "snapdom-source", code }, "*");
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : "Failed to load the frame renderer.";
          if (!closed) iframe.contentWindow?.postMessage({ token, type: "snapdom-error", message }, "*");
        });
      return;
    }
    if (data.type === "ready") {
      const analysis = data.analysis;
      const width = Math.round(analysis.width);
      const height = Math.round(analysis.height);
      const mismatch = iframe.width !== String(width) || iframe.height !== String(height);
      if (mismatch && !resized) {
        resized = true;
        iframe.style.width = `${width}px`;
        iframe.style.height = `${height}px`;
        iframe.width = String(width);
        iframe.height = String(height);
        iframe.contentWindow?.postMessage({ token, type: "remeasure" }, "*");
        return;
      }
      resolveReady(analysis);
      return;
    }
    if (data.type === "error") {
      const error = new ConvertError(data.message || "The HTML page failed to render.", "render");
      if (typeof data.index === "number" && pending.has(data.index)) {
        pending.get(data.index)?.reject(error);
        pending.delete(data.index);
      } else {
        rejectReady(error);
      }
      return;
    }
    if (data.type === "frame" && typeof data.index === "number") {
      const waiter = pending.get(data.index);
      if (!waiter) {
        data.bitmap.close();
        return;
      }
      pending.delete(data.index);
      waiter.resolve(data.bitmap);
    }
  };

  window.addEventListener("message", onMessage);
  const abort = () => {
    for (const waiter of pending.values()) waiter.reject(new CancelledError());
    pending.clear();
    rejectReady(new CancelledError());
    close();
  };
  if (signal.aborted) {
    abort();
    throw new CancelledError();
  }
  signal.addEventListener("abort", abort, { once: true });

  iframe.srcdoc = srcdoc;
  const timeout = window.setTimeout(() => {
    rejectReady(
      new ConvertError(
        "The page took too long to load. Check missing images, fonts, or scripts, then try again.",
        "resources",
      ),
    );
  }, 20000);

  try {
    const analysis = await ready;
    window.clearTimeout(timeout);
    return {
      analysis,
      capture(time: number, index: number) {
        if (closed || signal.aborted) return Promise.reject(new CancelledError());
        return new Promise<ImageBitmap>((resolve, reject) => {
          const timer = window.setTimeout(() => {
            pending.delete(index);
            reject(new ConvertError(`Frame ${index + 1} did not render in time.`, "render"));
          }, 20000);
          pending.set(index, {
            resolve: (bitmap) => {
              window.clearTimeout(timer);
              resolve(bitmap);
            },
            reject: (err) => {
              window.clearTimeout(timer);
              reject(err);
            },
          });
          iframe.contentWindow?.postMessage({ token, type: "capture", time, index }, "*");
        });
      },
      close() {
        signal.removeEventListener("abort", abort);
        close();
      },
    };
  } catch (err) {
    window.clearTimeout(timeout);
    close();
    throw err;
  }
}

async function encodeWithWebCodecs(args: {
  request: ConvertRequest;
  session: CaptureSession;
  geometry: OutputGeometry;
  analysis: HtmlAnalysis;
  choice: NonNullable<Awaited<ReturnType<typeof chooseEncoder>>>;
  total: number;
  setFrame: (value: number) => void;
  setEncoded: (value: number) => void;
  emit: (stage: ProgressUpdate["stage"], detail?: string, force?: boolean) => void;
}): Promise<Blob> {
  const worker = new Worker(new URL("./encoder.worker.ts", import.meta.url), { type: "module" });
  let settled = false;
  let ack = 0;
  let rejectDone: (err: Error) => void = () => {};
  let resolveDone: (buffer: ArrayBuffer) => void = () => {};
  let markStarted: () => void = () => {};
  let failStarted: (err: Error) => void = () => {};
  const started = new Promise<void>((resolve, reject) => {
    markStarted = resolve;
    failStarted = reject;
  });
  const done = new Promise<ArrayBuffer>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const stop = () => {
    if (settled) return;
    settled = true;
    const error = new CancelledError();
    failStarted(error);
    rejectDone(error);
    try {
      worker.postMessage({ type: "cancel" });
      worker.terminate();
    } catch {
      // Already stopped.
    }
  };
  args.request.signal.addEventListener("abort", stop, { once: true });

  worker.onmessage = (event: MessageEvent) => {
    const data = event.data as
      | { type: "started" }
      | { type: "encoded"; frames: number }
      | { type: "done"; buffer: ArrayBuffer; frames: number }
      | { type: "error"; message: string }
      | { type: "cancelled" };
    if (data.type === "started") markStarted();
    else if (data.type === "encoded") {
      ack = data.frames;
      args.setEncoded(data.frames);
      args.emit("capturing");
    } else if (data.type === "error") {
      const error = mapEncoderError(data.message);
      failStarted(error);
      rejectDone(error);
    } else if (data.type === "done") {
      resolveDone(data.buffer);
    } else if (data.type === "cancelled") {
      const error = new CancelledError();
      failStarted(error);
      rejectDone(error);
    }
  };
  worker.onerror = (event) => {
    const error = new ConvertError(event.message || "The encoder worker crashed.", "encoder");
    failStarted(error);
    rejectDone(error);
  };

  worker.postMessage({
    type: "start",
    width: args.geometry.width,
    height: args.geometry.height,
    fps: args.request.fps,
    bitrate: args.choice.bitrate,
    codec: args.choice.codec,
    hardwareAcceleration: args.choice.hardwareAcceleration,
    bitrateMode: args.choice.bitrateMode,
    background: args.analysis.background || "#000000",
    drawX: args.geometry.drawX,
    drawY: args.geometry.drawY,
    drawW: args.geometry.drawW,
    drawH: args.geometry.drawH,
  });

  try {
    await started;
    const dt = 1000 / args.request.fps;
    let inFlight = 0;

    for (let index = 0; index < args.total; index += 1) {
      throwIfAborted(args.request.signal);
      while (inFlight - ack > 2) {
        throwIfAborted(args.request.signal);
        await yieldToMain();
      }
      const bitmap = await args.session.capture(index * dt, index);
      throwIfAborted(args.request.signal);
      worker.postMessage({ type: "frame", bitmap, index }, [bitmap]);
      inFlight += 1;
      args.setFrame(index + 1);
      args.emit("capturing", `Frame ${index + 1} of ${args.total}`);
      await yieldToMain();
    }

    args.emit("encoding", "Flushing the H.264 encoder.", true);
    worker.postMessage({ type: "finish" });
    const buffer = await done;
    args.setEncoded(args.total);
    args.emit("finalizing", "Writing the MP4 container.", true);
    settled = true;
    worker.terminate();
    return new Blob([buffer], { type: "video/mp4" });
  } catch (err) {
    stop();
    throw err;
  } finally {
    args.request.signal.removeEventListener("abort", stop);
  }
}

async function encodeWithFfmpeg(args: {
  request: ConvertRequest;
  session: CaptureSession;
  geometry: OutputGeometry;
  analysis: HtmlAnalysis;
  bitrate: number;
  quality: QualityId;
  total: number;
  setFrame: (value: number) => void;
  setEncoded: (value: number) => void;
  emit: (stage: ProgressUpdate["stage"], detail?: string, force?: boolean) => void;
}): Promise<Blob> {
  const encoder = new FfmpegEncoder();
  const abort = () => encoder.dispose();
  args.request.signal.addEventListener("abort", abort, { once: true });
  try {
    args.emit("preparing", "Loading the single-threaded FFmpeg encoder.", true);
    await encoder.start(args.request.signal);
    const dt = 1000 / args.request.fps;
    for (let index = 0; index < args.total; index += 1) {
      throwIfAborted(args.request.signal);
      const bitmap = await args.session.capture(index * dt, index);
      args.setFrame(index + 1);
      args.emit("capturing", `Frame ${index + 1} of ${args.total}`, index === 0);
      await encoder.push({
        bitmap,
        geometry: args.geometry,
        background: args.analysis.background || "#000000",
        fps: args.request.fps,
        bitrate: args.bitrate,
        quality: args.quality,
        signal: args.request.signal,
        onBatch: (doneFrames) => {
          args.setEncoded(doneFrames);
          args.emit("encoding", "Encoding a batch of frames.", true);
        },
      });
      await yieldToMain();
    }
    args.emit("encoding", "Encoding the last frames.", true);
    args.emit("finalizing", "Packaging the MP4.", true);
    const blob = await encoder.finish();
    args.setEncoded(args.total);
    return blob;
  } finally {
    args.request.signal.removeEventListener("abort", abort);
    encoder.dispose();
  }
}

function mapEncoderError(message: string): Error {
  if (/memory|quota|out of memory/i.test(message)) {
    return new ConvertError(
      "The browser ran out of memory while encoding. Try 720p, a shorter duration, or close other tabs and retry.",
      "memory",
    );
  }
  if (/not supported|unsupported/i.test(message)) {
    return new ConvertError(
      `This browser rejected the H.264 settings for the selected size. ${message}`,
      "encoder",
    );
  }
  return new ConvertError(message || "H.264 encoding failed.", "encoder");
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new CancelledError();
}

async function yieldToMain() {
  const schedulerApi = globalThis as { scheduler?: { yield?: () => Promise<void> } };
  if (schedulerApi.scheduler?.yield) {
    await schedulerApi.scheduler.yield();
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}
