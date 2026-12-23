import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { flushSync } from "react-dom";
import {
  Download,
  LoaderCircle,
  Moon,
  Pause,
  Play,
  Sun,
  X,
} from "lucide-react";
import { buildSrcdoc } from "@/lib/convert/prepare-document";
import { validateHtml, inspectSource } from "@/lib/convert/inspect-source";
import {
  aspectLabel,
  computeOutputSize,
  DEFAULT_DURATION,
  DEFAULT_FPS,
  DEFAULT_QUALITY,
  estimateBytes,
  formatBytes,
  formatElapsed,
  frameCount,
  clampDuration,
  outputName,
  qualityBitrate,
  MAX_DURATION,
  MIN_DURATION,
} from "@/lib/convert/metrics";
import { convertHtmlToMp4 } from "@/lib/convert/pipeline";
import { webCodecsAvailable } from "@/lib/convert/codecs";
import {
  CancelledError,
  type AspectId,
  type Fps,
  type HtmlAnalysis,
  type ProgressUpdate,
  type QualityId,
  type ResolutionId,
  type StageId,
} from "@/lib/convert/types";

type SourceFile = {
  name: string;
  size: number;
  text: string;
  assets: File[];
};

const STAGES: { id: StageId; label: string }[] = [
  { id: "analyzing", label: "Analyzing HTML" },
  { id: "resources", label: "Loading fonts and resources" },
  { id: "preparing", label: "Preparing rendering environment" },
  { id: "capturing", label: "Capturing frames" },
  { id: "encoding", label: "Encoding H.264" },
  { id: "finalizing", label: "Finalizing MP4" },
  { id: "completed", label: "Completed" },
];

const RESOLUTIONS: { id: ResolutionId; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "720", label: "720p" },
  { id: "1080", label: "1080p" },
];

const QUALITIES: { id: QualityId; label: string }[] = [
  { id: "compact", label: "Compact (Smallest)" },
  { id: "balanced", label: "Balanced (<25 MB)" },
  { id: "high", label: "High (Sharpest)" },
];

const ASPECTS: { id: AspectId; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "16:9", label: "16:9" },
  { id: "9:16", label: "9:16" },
  { id: "1:1", label: "1:1" },
  { id: "4:5", label: "4:5" },
  { id: "3:4", label: "3:4" },
  { id: "4:3", label: "4:3" },
  { id: "custom", label: "Custom" },
];

export function ConverterApp() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [source, setSource] = useState<SourceFile | null>(null);
  const [liveSrc, setLiveSrc] = useState("");
  const [liveToken, setLiveToken] = useState("");
  const [analysis, setAnalysis] = useState<HtmlAnalysis | null>(null);
  const [prepareNote, setPrepareNote] = useState<string | null>(null);
  const [hot, setHot] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [duration, setDuration] = useState(DEFAULT_DURATION);
  const [durationNote, setDurationNote] = useState<string | null>(null);
  const [fps, setFps] = useState<Fps>(DEFAULT_FPS);
  const [resolution, setResolution] = useState<ResolutionId>("original");
  const [quality, setQuality] = useState<QualityId>(DEFAULT_QUALITY);
  const [aspect, setAspect] = useState<AspectId>("original");
  const [customWidth, setCustomWidth] = useState(1280);
  const [customHeight, setCustomHeight] = useState(720);
  const [progress, setProgress] = useState<ProgressUpdate | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [resultMeta, setResultMeta] = useState<{
    width: number;
    height: number;
    frames: number;
    fps: number;
    duration: number;
    engine: string;
    note: string | null;
    name: string;
  } | null>(null);
  const [engineHint, setEngineHint] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: 960, height: 540 });
  const [scale, setScale] = useState(1);
  const previewRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const urlRef = useRef<string | null>(null);
  const running = progress !== null && !["completed", "cancelled", "error", "idle"].includes(progress.stage);

  useEffect(() => {
    const stored = window.localStorage.getItem("vanta-theme");
    if (stored === "light") setTheme("light");
    setEngineHint(
      webCodecsAvailable()
        ? null
        : "This browser has no native H.264 encoder. Conversion will use the slower FFmpeg fallback at the same resolution and frame rate.",
    );
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("light", theme === "light");
    window.localStorage.setItem("vanta-theme", theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", theme === "light" ? "#eef3fa" : "#000000");
    }
  }, [theme]);

  const themeTransitionRef = useRef<{ finished: Promise<void>; skipTransition: () => void } | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);

  function applyTheme(next: "dark" | "light") {
    document.documentElement.classList.toggle("light", next === "light");
    setTheme(next);
  }

  function handleThemeChange(next: "dark" | "light", event: ReactMouseEvent<HTMLButtonElement>) {
    if (next === theme) return;

    const root = document.documentElement;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      applyTheme(next);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );

    root.style.setProperty("--theme-x", `${x}px`);
    root.style.setProperty("--theme-y", `${y}px`);
    root.style.setProperty("--theme-end-r", `${endRadius}px`);
    root.dataset.themeTransition = next;

    const docWithTransition = document as Document & {
      startViewTransition?: (callback: () => void) => {
        finished: Promise<void>;
        skipTransition: () => void;
      };
    };

    if (typeof docWithTransition.startViewTransition === "function") {
      try {
        themeTransitionRef.current?.skipTransition();
      } catch {
        // Ignore stale transition errors.
      }
      const transition = docWithTransition.startViewTransition(() => {
        flushSync(() => {
          applyTheme(next);
        });
      });
      themeTransitionRef.current = transition;
      void transition.finished.finally(() => {
        if (themeTransitionRef.current === transition) {
          themeTransitionRef.current = null;
          delete root.dataset.themeTransition;
        }
      });
      return;
    }

    // Fallback for browsers without the View Transitions API.
    root.classList.add("theme-fallback-transition");
    applyTheme(next);
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
    }
    fallbackTimerRef.current = window.setTimeout(() => {
      root.classList.remove("theme-fallback-transition");
      delete root.dataset.themeTransition;
      fallbackTimerRef.current = null;
    }, 650);
  }

  useEffect(() => {
    const node = previewRef.current;
    if (!node || !viewport.width || !viewport.height) return;
    const measure = () => {
      const next = Math.min(node.clientWidth / viewport.width, node.clientHeight / viewport.height);
      setScale(Number.isFinite(next) && next > 0 ? next : 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [viewport]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    const token = crypto.randomUUID();
    setLiveToken(token);
    setAnalysis(null);
    const inspection = inspectSource(source.text);
    if (inspection.guessedWidth && inspection.guessedHeight) {
      setViewport({ width: inspection.guessedWidth, height: inspection.guessedHeight });
    }
    setPrepareNote("Reading the HTML…");
    void buildSrcdoc({ html: source.text, mode: "live", token, assets: source.assets })
      .then((built) => {
        if (cancelled) return;
        setLiveSrc(built.srcdoc);
        if (built.missing.length) {
          setPrepareNote(
            `Missing relative files: ${built.missing.slice(0, 4).join(", ")}. Add them with “Add assets” if the preview looks incomplete.`,
          );
        } else {
          setPrepareNote(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setPrepareNote(err instanceof Error ? err.message : "Could not prepare the preview.");
      });
    return () => {
      cancelled = true;
    };
  }, [source]);

  useEffect(() => {
    if (!liveToken) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { token?: string; type?: string; analysis?: HtmlAnalysis; message?: string };
      if (!data || data.token !== liveToken) return;
      if (data.type === "ready" && data.analysis) {
        const next = data.analysis;
        next.aspect = aspectLabel(next.width, next.height);
        setViewport({ width: next.width, height: next.height });
        setAnalysis(next);
        setPlaying(true);
      } else if (data.type === "error" && data.message) {
        setPrepareNote(data.message);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [liveToken]);

  const frames = frameCount(duration, fps);
  const geometry = useMemo(() => {
    if (!analysis) return null;
    return computeOutputSize({
      srcWidth: analysis.width,
      srcHeight: analysis.height,
      resolution,
      aspect,
      customWidth,
      customHeight,
    });
  }, [analysis, resolution, aspect, customWidth, customHeight]);
  const bitrate = geometry ? qualityBitrate(geometry.width, geometry.height, fps, quality) : 0;
  const estimated = bitrate ? estimateBytes(bitrate, duration) : 0;

  function rememberUrl(next: string | null) {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = next;
    setResultUrl(next);
  }

  async function ingest(file: File, assets: File[]) {
    const text = await file.text();
    const problem = validateHtml(text, file.name);
    if (problem) {
      setError(problem);
      return;
    }
    abortRef.current?.abort();
    rememberUrl(null);
    setResultMeta(null);
    setProgress(null);
    setError(null);
    setSource({ name: file.name, size: file.size, text, assets });
  }

  async function onPickFiles(files: FileList | File[]) {
    const list = [...files];
    if (!list.length) return;
    const html = list.filter((file) => /\.html?$/i.test(file.name));
    const assets = list.filter((file) => !/\.html?$/i.test(file.name));
    if (!html.length && source) {
      setSource({ ...source, assets: [...source.assets, ...assets] });
      return;
    }
    const primary = html[0];
    if (!primary) {
      setError("Drop an .html or .htm file to begin.");
      return;
    }
    if (html.length > 1) {
      setError("Only the first HTML file was used. Extra HTML files were ignored.");
    }
    await ingest(primary, assets);
  }

  async function loadSample() {
    setError(null);
    const response = await fetch("/htmltomp4/samples/aurora.html");
    if (!response.ok) {
      setError("The sample animation could not be loaded.");
      return;
    }
    const text = await response.text();
    const file = new File([text], "aurora.html", { type: "text/html" });
    await ingest(file, []);
  }

  function postPreview(type: "play" | "pause") {
    frameRef.current?.contentWindow?.postMessage({ token: liveToken, type }, "*");
    setPlaying(type === "play");
  }

  async function convert() {
    if (!source || running) return;
    if (!analysis) {
      setError("Wait until the HTML preview has finished loading.");
      return;
    }
    setError(null);
    rememberUrl(null);
    setResultMeta(null);
    const controller = new AbortController();
    abortRef.current = controller;
    postPreview("pause");
    try {
      const result = await convertHtmlToMp4({
        html: source.text,
        assets: source.assets,
        duration,
        fps,
        resolution,
        quality,
        aspect,
        customWidth,
        customHeight,
        signal: controller.signal,
        onProgress: setProgress,
      });
      const url = URL.createObjectURL(result.blob);
      rememberUrl(url);
      setResultMeta({
        width: result.width,
        height: result.height,
        frames: result.frames,
        fps: result.fps,
        duration: result.duration,
        engine: result.engine,
        note: result.note,
        name: outputName(source.name),
      });
    } catch (err) {
      if (err instanceof CancelledError || controller.signal.aborted) {
        setProgress((current) =>
          current
            ? { ...current, stage: "cancelled", detail: "Conversion cancelled." }
            : {
                stage: "cancelled",
                frame: 0,
                encoded: 0,
                total: frames,
                elapsedMs: 0,
                engine: "",
                detail: "Conversion cancelled.",
              },
        );
        return;
      }
      const message = err instanceof Error ? err.message : "Conversion failed.";
      setError(message);
      setProgress((current) => ({
        stage: "error",
        frame: current?.frame ?? 0,
        encoded: current?.encoded ?? 0,
        total: current?.total ?? frames,
        elapsedMs: current?.elapsedMs ?? 0,
        engine: current?.engine ?? "",
        detail: message,
      }));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  function cancel() {
    abortRef.current?.abort();
  }

  function resetSettings() {
    cancel();
    setDuration(DEFAULT_DURATION);
    setDurationNote(null);
    setFps(DEFAULT_FPS);
    setResolution("original");
    setAspect("original");
    setCustomWidth(1280);
    setCustomHeight(720);
    setError(null);
    setProgress(null);
    rememberUrl(null);
    setResultMeta(null);
  }

  function removeFile() {
    cancel();
    setSource(null);
    setLiveSrc("");
    setLiveToken("");
    setAnalysis(null);
    setPrepareNote(null);
    setError(null);
    setProgress(null);
    rememberUrl(null);
    setResultMeta(null);
  }

  const worked =
    progress && progress.total > 0
      ? progress.stage === "completed"
        ? progress.total
        : progress.stage === "capturing"
          ? progress.frame
          : Math.max(progress.encoded, progress.frame)
      : 0;
  const shownPercent = progress && progress.total > 0 ? Math.max(0, Math.min(100, Math.round((worked / progress.total) * 100))) : 0;

  return (
    <main className="app">
      <header className="topbar">
        <div>
          <h1 className="brand-name">thisisummam</h1>
          <p className="brand-sub">HTML to MP4, in the browser</p>
        </div>
        <div className="controls">
          <div className="theme-switch" role="group" aria-label="Theme">
            <span
              className={theme === "light" ? "theme-thumb is-light" : "theme-thumb"}
              aria-hidden="true"
            />
            <button
              type="button"
              className={theme === "dark" ? "theme-btn is-active" : "theme-btn"}
              aria-pressed={theme === "dark"}
              aria-label="Dark theme"
              onClick={(event) => handleThemeChange("dark", event)}
            >
              <Moon />
            </button>
            <button
              type="button"
              className={theme === "light" ? "theme-btn is-active" : "theme-btn"}
              aria-pressed={theme === "light"}
              aria-label="Light theme"
              onClick={(event) => handleThemeChange("light", event)}
            >
              <Sun />
            </button>
          </div>
        </div>
      </header>

      <section className="stage">
        <div className={liveSrc ? "panel has-preview" : "panel"}>
          {liveSrc ? (
            <>
              <div className="panel-head">
                <p className="file-meta panel-file">
                  {source?.name} · {source ? formatBytes(source.size) : ""}
                </p>
                <div className="panel-head-actions">
                  <button type="button" className="format-btn" disabled={!analysis} onClick={() => postPreview(playing ? "pause" : "play")}>
                    {playing ? <Pause /> : <Play />}
                    {playing ? "Pause" : "Play"}
                  </button>
                  <button type="button" className="format-btn" onClick={removeFile}>
                    <X />
                    Remove
                  </button>
                </div>
              </div>
              <div className="preview-fit" ref={previewRef}>
                <div
                  className="preview-slot"
                  style={{ width: Math.max(1, viewport.width * scale), height: Math.max(1, viewport.height * scale) }}
                >
                  <iframe
                    ref={frameRef}
                    title="Source HTML preview"
                    sandbox="allow-scripts"
                    referrerPolicy="no-referrer"
                    srcDoc={liveSrc}
                    style={{
                      width: viewport.width,
                      height: viewport.height,
                      transform: `scale(${scale})`,
                    }}
                  />
                  {!analysis ? <span className="capture-veil">Loading</span> : null}
                </div>
              </div>
            </>
          ) : (
            <label
              className={hot ? "dropzone is-hot" : "dropzone"}
              onDragOver={(event) => {
                event.preventDefault();
                setHot(true);
              }}
              onDragLeave={() => setHot(false)}
              onDrop={(event) => {
                event.preventDefault();
                setHot(false);
                void onPickFiles(event.dataTransfer.files);
              }}
            >
              <input
                className="file-input"
                type="file"
                accept=".html,.htm,text/html"
                onChange={(event) => {
                  const files = event.target.files;
                  if (files) void onPickFiles(files);
                  event.target.value = "";
                }}
              />
              <span className="file-glyph" aria-hidden="true">
                <svg viewBox="0 0 74 78" fill="none">
                  <path
                    d="M14 6h30l16 16v46a6 6 0 0 1-6 6H14a6 6 0 0 1-6-6V12a6 6 0 0 1 6-6Z"
                    stroke="currentColor"
                    strokeWidth="2.4"
                  />
                  <path d="M44 6v16h16" stroke="currentColor" strokeWidth="2.4" />
                </svg>
                <span className="plus-badge">
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.8" />
                  </svg>
                </span>
              </span>
              <p className="drop-title">Drop an HTML file</p>
              <p className="browse-line">or browse .html / .htm</p>
              <button
                type="button"
                className="format-btn sample-btn"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void loadSample();
                }}
              >
                Load sample animation
              </button>
            </label>
          )}
        </div>

        <div className="panel">
          <div className={resultUrl ? "output" : "output"}>
            {resultUrl && resultMeta ? (
              <>
                <h2 className="output-title">MP4 ready</h2>
                <div className="output-frame">
                  <video src={resultUrl} controls playsInline preload="metadata" />
                </div>
                <p className="output-caption">
                  {resultMeta.width}×{resultMeta.height} · {resultMeta.duration}s · {resultMeta.fps} FPS ·{" "}
                  {resultMeta.frames.toLocaleString()} frames
                </p>
                <p className="file-meta">{resultMeta.engine}</p>
              </>
            ) : (
              <>
                <h2 className="output-title">MP4</h2>
                <div className="output-marks" aria-hidden="true">
                  <span className="format-mark">H.264</span>
                  <span className="format-mark">MP4</span>
                </div>
                <p className={error ? "output-caption is-error" : "output-caption"}>
                  {error || "Upload HTML to render a video at the original size and 60 FPS."}
                </p>
              </>
            )}
          </div>
        </div>
      </section>

      <section className="actions">
        <button
          type="button"
          className={running ? "action action-convert is-busy" : "action action-convert"}
          disabled={!source || running || !analysis}
          onClick={() => void convert()}
        >
          {running ? <LoaderCircle className="spin" /> : null}
          {running ? "Converting" : "Convert"}
        </button>
        <a
          className={resultUrl ? "action action-download is-ready" : "action action-download"}
          href={resultUrl ?? undefined}
          download={resultMeta?.name ?? "vanta.mp4"}
          aria-disabled={!resultUrl}
          onClick={(event) => {
            if (!resultUrl) event.preventDefault();
          }}
        >
          <Download />
          Download MP4
        </a>
      </section>

      {progress ? (
        <section className="progress-card" aria-live="polite">
          <div className="progress-row">
            <p className="progress-label">
              {progress.stage === "cancelled"
                ? "Cancelled"
                : progress.stage === "error"
                  ? "Could not finish"
                  : (STAGES.find((item) => item.id === progress.stage)?.label ?? "Working")}
            </p>
            <div className="progress-actions">
              <span className="file-meta">{formatElapsed(progress.elapsedMs)}</span>
              {running ? (
                <button type="button" className="format-btn" onClick={cancel}>
                  Cancel
                </button>
              ) : null}
              <button type="button" className="format-btn" onClick={resetSettings}>
                Reset
              </button>
            </div>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={shownPercent}
            aria-label="Conversion progress"
          >
            <span className="progress-fill" style={{ width: `${shownPercent}%` }} />
          </div>
          <p className="file-meta">
            {progress.engine ? `${progress.engine} · ` : ""}
            {progress.frame.toLocaleString()} captured / {progress.total.toLocaleString()} frames
            {progress.encoded ? ` · ${progress.encoded.toLocaleString()} encoded` : ""}
            {` · ${shownPercent}%`}
          </p>
          {progress.detail ? <p className={progress.stage === "error" ? "setting-note is-error" : "setting-note"}>{progress.detail}</p> : null}
          <div className="badges">
            {(() => {
              const activeStage = STAGES.find((item) => item.id === progress.stage);
              if (!activeStage) {
                return (
                  <span className="badge">
                    {progress.stage === "cancelled"
                      ? "Cancelled"
                      : progress.stage === "error"
                        ? "Could not finish"
                        : "Working"}
                  </span>
                );
              }
              const done = progress.stage === "completed";
              return (
                <span className="badge">
                  {done ? "● " : "▸ "}
                  {activeStage.label}
                </span>
              );
            })()}
          </div>
        </section>
      ) : null}

      <section className="meta-bar">
        <article className="meta-card">
          <p className="field-label">Page</p>
          {analysis ? (
            <>
              <div className="badges">
                <span className="badge">
                  {analysis.width}×{analysis.height}
                </span>
                <span className="badge">{analysis.aspect}</span>
                <span className="badge">{analysis.cssAnimations} CSS</span>
                <span className="badge">{analysis.waapi} WAAPI</span>
                <span className="badge">{analysis.transitions} transitions</span>
                {analysis.usesRaf ? <span className="badge">requestAnimationFrame</span> : null}
                {analysis.canvases ? <span className="badge">{analysis.canvases} canvas</span> : null}
                {analysis.infinite ? <span className="badge is-warn">Infinite</span> : null}
              </div>
              <p className="info-note">
                {analysis.infinite || analysis.usesRaf
                  ? "Duration cannot be determined automatically for infinite or scripted motion. The video length stays at your setting. Default is 30 seconds."
                  : analysis.finiteDurationsMs.length
                    ? `Detected motion around ${Math.max(...analysis.finiteDurationsMs.map((value) => value / 1000)).toFixed(1)}s. That does not change the 30 second default.`
                    : "No finite animation length was found. The video uses the duration you set, 30 seconds by default."}
              </p>
              {analysis.limitations.map((item) => (
                <p key={item} className="info-note">
                  {item}
                </p>
              ))}
              {analysis.warnings.map((item) => (
                <p key={item} className="setting-note is-error">
                  {item}
                </p>
              ))}
            </>
          ) : (
            <p className="info-note">{prepareNote || "Original size, aspect, and detected motion appear here after upload."}</p>
          )}
          {source ? (
            <div className="panel-head-actions asset-row">
              <label className="format-btn">
                Add assets
                <input
                  className="file-input"
                  type="file"
                  multiple
                  onChange={(event) => {
                    const files = event.target.files;
                    if (files && source) {
                      setSource({ ...source, assets: [...source.assets, ...files] });
                    }
                    event.target.value = "";
                  }}
                />
              </label>
              {source.assets.length ? <span className="badge">{source.assets.length} assets</span> : null}
            </div>
          ) : null}
          {engineHint ? <p className="setting-note">{engineHint}</p> : null}
          {resultMeta?.note ? <p className="setting-note">{resultMeta.note}</p> : null}
        </article>

        <article className="meta-card">
          <p className="field-label">Export</p>
          <div className="settings-grid">
            <label className="field">
              <span className="field-label">Duration</span>
              <input
                className="field-control"
                type="number"
                min={MIN_DURATION}
                max={MAX_DURATION}
                step={1}
                value={duration}
                disabled={running}
                onChange={(event) => {
                  const raw = Number(event.target.value);
                  if (!Number.isFinite(raw)) return;
                  const next = clampDuration(raw);
                  setDuration(next.value);
                  setDurationNote(next.clamped ? `Duration must stay between ${MIN_DURATION} and ${MAX_DURATION} seconds.` : null);
                }}
              />
            </label>
            <label className="field">
              <span className="field-label">Resolution</span>
              <select
                className="field-control"
                value={resolution}
                disabled={running}
                onChange={(event) => setResolution(event.target.value as ResolutionId)}
              >
                {RESOLUTIONS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field custom-span">
              <span className="field-label">Compression</span>
              <select
                className="field-control"
                value={quality}
                disabled={running}
                onChange={(event) => setQuality(event.target.value as QualityId)}
              >
                {QUALITIES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field custom-span">
              <span className="field-label">Aspect ratio</span>
              <select
                className="field-control"
                value={aspect}
                disabled={running}
                onChange={(event) => setAspect(event.target.value as AspectId)}
              >
                {ASPECTS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            {aspect === "custom" ? (
              <div className="custom-span custom-size">
                <input
                  className="field-control"
                  type="number"
                  min={16}
                  max={7680}
                  value={customWidth}
                  disabled={running}
                  aria-label="Custom width"
                  onChange={(event) => setCustomWidth(Math.max(16, Math.round(Number(event.target.value) || 16)))}
                />
                <span className="file-meta">×</span>
                <input
                  className="field-control"
                  type="number"
                  min={16}
                  max={7680}
                  value={customHeight}
                  disabled={running}
                  aria-label="Custom height"
                  onChange={(event) => setCustomHeight(Math.max(16, Math.round(Number(event.target.value) || 16)))}
                />
              </div>
            ) : null}
            <div className="field custom-span">
              <span className="field-label">Frame rate</span>
              <div className="seg" role="group" aria-label="Frame rate">
                {([30, 60] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={fps === value ? "format-btn is-active" : "format-btn"}
                    aria-pressed={fps === value}
                    disabled={running}
                    onClick={() => setFps(value)}
                  >
                    {value} FPS
                  </button>
                ))}
              </div>
            </div>
          </div>
          {durationNote ? <p className="setting-note is-error">{durationNote}</p> : null}
          <div className="badges">
            <span className="badge">Default 30s</span>
            <span className="badge">Max {MAX_DURATION}s</span>
            <span className="badge">Default 60 FPS</span>
            <span className="badge">{frames.toLocaleString()} frames</span>
            {geometry ? (
              <span className="badge">
                {geometry.width}×{geometry.height}
                {geometry.letterboxed ? " letterboxed" : ""}
              </span>
            ) : (
              <span className="badge">Original size</span>
            )}
            {estimated ? <span className="badge">About {formatBytes(estimated)}</span> : null}
          </div>
          <p className="info-note">
            Every selected frame is encoded. 60 FPS is not reduced to 30. Balanced uses smart VBR H.264 tuned for sharp UI and motion graphics, keeping 30s 1080p60 output under 25 MB.
          </p>
        </article>
      </section>
    </main>
  );
}