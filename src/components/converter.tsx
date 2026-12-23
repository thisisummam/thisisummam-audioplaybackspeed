import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { flushSync } from "react-dom";
import { Check, Download, FileUp, Moon, Pause, Play, Plus, RefreshCw, Sun, X } from "lucide-react";
import {
  decodeAudioFile,
  encodeBuffer,
  getAudioContext,
  peaksFromBuffer,
  renderAtSpeed,
  reversedCopy,
} from "@/lib/audio/convert";
import {
  AUDIO_ACCEPT,
  DEFAULT_OUTPUT_FORMAT,
  OUTPUT_FORMAT_OPTIONS,
  isAudioFile,
  type OutputFormat,
} from "@/lib/audio/formats";
import {
  formatBytes,
  formatClock,
  formatSpeed,
  modeLabel,
  outputFileName,
  snapSpeed,
  speedRatio,
} from "@/lib/audio/speed";

type Phase = "idle" | "busy" | "ready";
type Theme = "dark" | "light";
type ViewTransitionLike = {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
};
type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void) => ViewTransitionLike;
};
type OutputFile = { speed: number; format: OutputFormat; url: string; name: string };
type Engine = {
  ctx: AudioContext | null;
  source: AudioBufferSourceNode | null;
  playing: boolean;
  offset: number;
  startedAt: number;
  rate: number;
  buffer: AudioBuffer | null;
};

function Spinner() {
  return (
    <svg className="spin" width="24" height="24" viewBox="0 0 36 36" aria-hidden="true">
      <circle cx="18" cy="18" r="14" fill="none" stroke="var(--pill-border)" strokeWidth="3.5" />
      <circle
        cx="18"
        cy="18"
        r="14"
        fill="none"
        stroke="var(--active-ring)"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeDasharray="26 88"
      />
    </svg>
  );
}

export function Converter() {
  const [theme, setTheme] = useState<Theme>("dark");
  const [speed, setSpeed] = useState(1);
  const [outputFormat, setOutputFormat] = useState<OutputFormat>(DEFAULT_OUTPUT_FORMAT);
  const [phase, setPhase] = useState<Phase>("idle");
  const [busyLabel, setBusyLabel] = useState("Reading audio...");
  const [fileInfo, setFileInfo] = useState<{ name: string; size: number } | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [usingRender, setUsingRender] = useState(false);
  const [output, setOutput] = useState<OutputFile | null>(null);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [clock, setClock] = useState("00:00 / 00:00");
  const [dragging, setDragging] = useState(false);

  const speedRef = useRef(speed);
  const outputFormatRef = useRef(outputFormat);
  const fileRef = useRef(fileInfo);
  const outputRef = useRef(output);
  const phaseRef = useRef(phase);
  const originalRef = useRef<AudioBuffer | null>(null);
  const reversedRef = useRef<AudioBuffer | null>(null);
  const renderedRef = useRef<AudioBuffer | null>(null);
  const renderedSpeedRef = useRef<number | null>(null);
  const sourcePeaksRef = useRef<number[]>([]);
  const renderedPeaksRef = useRef<number[]>([]);
  const peaksRef = useRef<number[]>([]);
  const jobRef = useRef(0);
  const dirtyRef = useRef(false);
  const dragDepth = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const themeTransitionRef = useRef<ViewTransitionLike | null>(null);
  const themeTransitionIdRef = useRef(0);
  const themeFallbackTimerRef = useRef<number | null>(null);
  const themeWaveRef = useRef<HTMLDivElement | null>(null);
  const engRef = useRef<Engine>({
    ctx: null,
    source: null,
    playing: false,
    offset: 0,
    startedAt: 0,
    rate: 1,
    buffer: null,
  });

  speedRef.current = speed;
  outputFormatRef.current = outputFormat;
  fileRef.current = fileInfo;
  outputRef.current = output;
  phaseRef.current = phase;
  peaksRef.current = peaks;

  function peekTarget(nextSpeed: number): { buffer: AudioBuffer; rate: number } | null {
    const original = originalRef.current;
    if (!original || nextSpeed === 0) return null;
    if (renderedRef.current && renderedSpeedRef.current === nextSpeed) {
      return { buffer: renderedRef.current, rate: 1 };
    }
    if (nextSpeed < 0 && reversedRef.current) {
      return { buffer: reversedRef.current, rate: -nextSpeed };
    }
    return { buffer: original, rate: Math.abs(nextSpeed) };
  }

  function metrics() {
    const eng = engRef.current;
    const nextSpeed = speedRef.current;
    let buffer = eng.buffer;
    let rate = eng.rate || 1;
    let offset = eng.offset;
    if (eng.playing && eng.ctx && buffer) {
      offset = Math.min(buffer.duration, eng.offset + (eng.ctx.currentTime - eng.startedAt) * eng.rate);
    } else {
      const target = peekTarget(nextSpeed);
      if (!target) return { cur: 0, total: 0, ratio: 0 };
      buffer = target.buffer;
      rate = target.rate;
      offset = Math.min(buffer.duration, offset);
    }
    if (!buffer || rate <= 0) return { cur: 0, total: 0, ratio: 0 };
    const ratio = buffer.duration > 0 ? offset / buffer.duration : 0;
    return { cur: offset / rate, total: buffer.duration / rate, ratio };
  }

  function publishClock() {
    const m = metrics();
    setClock(`${formatClock(m.cur)} / ${formatClock(m.total)}`);
    dirtyRef.current = true;
  }

  function drawWave(ratio: number) {
    const canvas = canvasRef.current;
    const data = peaksRef.current;
    if (!canvas || data.length < 2) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w < 2 || h < 2) return;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const g = canvas.getContext("2d");
    if (!g) return;
    const styles = getComputedStyle(document.documentElement);
    const c1 = styles.getPropertyValue("--wave-1").trim() || "#123a9c";
    const c2 = styles.getPropertyValue("--wave-2").trim() || "#6aa2ff";
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    const mid = h / 2;
    const paint = (alpha: number, from: number, to: number) => {
      g.save();
      g.beginPath();
      g.rect(from * w, 0, Math.max(0, (to - from) * w), h);
      g.clip();
      g.globalAlpha = alpha;
      g.beginPath();
      const n = data.length;
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w;
        const y = mid - data[i] * (mid - 3);
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      for (let i = n - 1; i >= 0; i--) {
        const x = (i / (n - 1)) * w;
        const y = mid + data[i] * (mid - 3);
        g.lineTo(x, y);
      }
      g.closePath();
      g.fillStyle = grad;
      g.fill();
      g.restore();
    };
    paint(0.35, 0, 1);
    if (ratio > 0.002) paint(1, 0, Math.min(1, ratio));
  }

  const apiRef = useRef({ metrics, drawWave });
  apiRef.current = { metrics, drawWave };

  useEffect(() => {
    const saved = localStorage.getItem("uac-theme");
    if (saved === "light" || saved === "dark") setTheme(saved);
  }, []);

  useEffect(() => {
    let frame = 0;
    let last = 0;
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop);
      const eng = engRef.current;
      if (!eng.playing && !dirtyRef.current) return;
      const m = apiRef.current.metrics();
      apiRef.current.drawWave(m.ratio);
      dirtyRef.current = false;
      if (eng.playing && t - last > 100) {
        last = t;
        setClock(`${formatClock(m.cur)} / ${formatClock(m.total)}`);
      }
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    dirtyRef.current = true;
  }, [theme, peaks, usingRender]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const parent = canvas?.parentElement;
    if (!parent) return;
    const observer = new ResizeObserver(() => {
      dirtyRef.current = true;
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [peaks.length]);

  useEffect(() => {
    const block = (event: DragEvent) => {
      if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return () => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);

  useEffect(() => {
    return () => {
      const eng = engRef.current;
      if (eng.source) {
        eng.source.onended = null;
        try {
          eng.source.stop();
        } catch {
          /* already stopped */
        }
      }
      if (themeFallbackTimerRef.current !== null) {
        window.clearTimeout(themeFallbackTimerRef.current);
      }
      if (themeWaveRef.current) {
        themeWaveRef.current.remove();
        themeWaveRef.current = null;
      }
      if (outputRef.current) URL.revokeObjectURL(outputRef.current.url);
    };
  }, []);

  function applyThemeDom(next: Theme) {
    setTheme(next);
    document.documentElement.classList.toggle("light", next === "light");
    localStorage.setItem("uac-theme", next);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", next === "light" ? "#eef3fa" : "#000000");
    dirtyRef.current = true;
    apiRef.current.drawWave(apiRef.current.metrics().ratio);
  }

  function spawnThemeWave(x: number, y: number, maxDist: number, next: Theme) {
    if (themeWaveRef.current) {
      themeWaveRef.current.remove();
      themeWaveRef.current = null;
    }

    const size = Math.ceil(maxDist * 2.25);
    const wave = document.createElement("div");
    wave.className = "theme-wave";
    wave.dataset.to = next;
    wave.setAttribute("aria-hidden", "true");
    wave.style.left = `${x}px`;
    wave.style.top = `${y}px`;
    wave.style.width = `${size}px`;
    wave.style.height = `${size}px`;
    document.body.appendChild(wave);
    themeWaveRef.current = wave;

    const animation = wave.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.02)", opacity: 0.9 },
        { transform: "translate(-50%, -50%) scale(0.58)", opacity: 0.52, offset: 0.52 },
        { transform: "translate(-50%, -50%) scale(1.08)", opacity: 0 },
      ],
      {
        duration: 820,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      },
    );

    const cleanup = () => {
      if (themeWaveRef.current === wave) themeWaveRef.current = null;
      wave.remove();
    };
    animation.onfinish = cleanup;
    animation.oncancel = cleanup;
  }

  function chooseTheme(next: Theme, event?: ReactMouseEvent<HTMLButtonElement>) {
    if (next === theme) return;

    const root = document.documentElement;
    const rect = event?.currentTarget.getBoundingClientRect();
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    const y = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
    const maxDist = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    const feather = Math.round(Math.min(360, Math.max(180, maxDist * 0.28)));
    const endRadius = Math.ceil(maxDist + feather);

    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) {
      applyThemeDom(next);
      return;
    }

    const doc = document as DocumentWithViewTransition;
    if (typeof doc.startViewTransition === "function") {
      const transitionId = ++themeTransitionIdRef.current;
      themeTransitionRef.current?.skipTransition?.();

      root.style.setProperty("--theme-x", `${x}px`);
      root.style.setProperty("--theme-y", `${y}px`);
      root.style.setProperty("--theme-feather", `${feather}px`);
      root.classList.add("theme-transitioning");
      root.dataset.themeTransition = next;

      spawnThemeWave(x, y, maxDist, next);

      const transition = doc.startViewTransition(() => {
        flushSync(() => {
          applyThemeDom(next);
        });
      });
      themeTransitionRef.current = transition;

      transition.ready
        .then(() => {
          if (transitionId !== themeTransitionIdRef.current) return;
          root.animate(
            [
              { "--theme-reveal": "0px" } as Keyframe,
              { "--theme-reveal": `${endRadius}px` } as Keyframe,
            ],
            {
              duration: 760,
              easing: "cubic-bezier(0.22, 1, 0.36, 1)",
              pseudoElement: "::view-transition-new(root)",
              fill: "forwards",
            },
          );
        })
        .catch(() => {
          /* transition skipped */
        });

      transition.finished.finally(() => {
        if (transitionId !== themeTransitionIdRef.current) return;
        themeTransitionRef.current = null;
        root.classList.remove("theme-transitioning");
        delete root.dataset.themeTransition;
        root.style.removeProperty("--theme-x");
        root.style.removeProperty("--theme-y");
        root.style.removeProperty("--theme-feather");
      });
      return;
    }

    // Fallback halus untuk browser yang belum mendukung View Transitions API
    if (themeFallbackTimerRef.current !== null) {
      window.clearTimeout(themeFallbackTimerRef.current);
    }
    root.classList.add("theme-color-fallback");
    spawnThemeWave(x, y, maxDist, next);
    applyThemeDom(next);
    themeFallbackTimerRef.current = window.setTimeout(() => {
      root.classList.remove("theme-color-fallback");
      themeFallbackTimerRef.current = null;
    }, 820);
  }

  function halt() {
    const eng = engRef.current;
    if (eng.source) {
      eng.source.onended = null;
      try {
        eng.source.stop();
      } catch {
        /* already stopped */
      }
      eng.source.disconnect();
      eng.source = null;
    }
    eng.playing = false;
    setPlaying(false);
  }

  function forgetOutput() {
    if (outputRef.current) URL.revokeObjectURL(outputRef.current.url);
    outputRef.current = null;
    renderedRef.current = null;
    renderedSpeedRef.current = null;
    renderedPeaksRef.current = [];
    setOutput(null);
    setUsingRender(false);
  }

  function clearFile() {
    jobRef.current += 1;
    halt();
    originalRef.current = null;
    reversedRef.current = null;
    forgetOutput();
    setFileInfo(null);
    fileRef.current = null;
    setPeaks([]);
    sourcePeaksRef.current = [];
    setError("");
    setPhase("idle");
    phaseRef.current = "idle";
    setClock("00:00 / 00:00");
    engRef.current.offset = 0;
    engRef.current.buffer = null;
    if (inputRef.current) inputRef.current.value = "";
  }

  function applySpeed(value: number) {
    const next = snapSpeed(value);
    if (engRef.current.playing && engRef.current.ctx && engRef.current.buffer) {
      const pos =
        engRef.current.offset +
        (engRef.current.ctx.currentTime - engRef.current.startedAt) * engRef.current.rate;
      engRef.current.offset = pos;
    }
    halt();
    engRef.current.offset = 0;
    setSpeed(next);
    speedRef.current = next;
    const match = renderedSpeedRef.current === next && Boolean(renderedRef.current);
    setUsingRender(match);
    if (match) setPeaks(renderedPeaksRef.current);
    else if (sourcePeaksRef.current.length) {
      const src = sourcePeaksRef.current;
      setPeaks(next < 0 ? [...src].reverse() : src);
    }
    publishClock();
  }

  async function loadFile(file: File) {
    if (!isAudioFile(file)) {
      setError("Only audio files are supported (MP3, WAV, FLAC, OGG, Opus, AAC, AIFF, DSD, DTS, Dolby, game audio, etc.).");
      return;
    }
    if (file.size > 400 * 1024 * 1024) {
      setError("This file is too large. Try something under 400 MB.");
      return;
    }
    const job = ++jobRef.current;
    halt();
    originalRef.current = null;
    reversedRef.current = null;
    forgetOutput();
    setError("");
    setPeaks([]);
    setClock("00:00 / 00:00");
    const info = { name: file.name, size: file.size };
    setFileInfo(info);
    fileRef.current = info;
    phaseRef.current = "busy";
    setPhase("busy");
    setBusyLabel("Reading audio...");
    engRef.current.offset = 0;
    engRef.current.buffer = null;
    try {
      const buffer = await decodeAudioFile(file, (label, ratio) => {
        if (job !== jobRef.current) return;
        const pct = Math.round(ratio * 100);
        setBusyLabel(pct > 0 && pct < 100 ? `${label.replace(/\.\.\.$/, "")}... ${pct}%` : label);
      });
      if (job !== jobRef.current) return;
      originalRef.current = buffer;
      const nextPeaks = peaksFromBuffer(buffer);
      sourcePeaksRef.current = nextPeaks;
      setPeaks(speedRef.current < 0 ? [...nextPeaks].reverse() : nextPeaks);
      setUsingRender(false);
      engRef.current.buffer = buffer;
      engRef.current.rate = Math.abs(speedRef.current) || 1;
      phaseRef.current = "ready";
      setPhase("ready");
      publishClock();
    } catch (err) {
      if (job !== jobRef.current) return;
      originalRef.current = null;
      setFileInfo(null);
      fileRef.current = null;
      phaseRef.current = "idle";
      setPhase("idle");
      setError(err instanceof Error ? err.message : "Couldn't read this file.");
    }
  }

  function chooseOutputFormat(nextFormat: OutputFormat) {
    if (nextFormat === outputFormatRef.current || phaseRef.current === "busy") return;
    setOutputFormat(nextFormat);
    outputFormatRef.current = nextFormat;
    setError("");
  }

  async function convert() {
    const original = originalRef.current;
    const nextSpeed = speedRef.current;
    const nextFormat = outputFormatRef.current;
    const formatLabel = nextFormat.toUpperCase();
    if (!original || phaseRef.current === "busy") return;
    if (nextSpeed === 0) {
      setError("0.0x is silent. Move the slider off zero.");
      return;
    }
    if (
      renderedRef.current &&
      renderedSpeedRef.current === nextSpeed &&
      outputRef.current &&
      outputRef.current.format === nextFormat
    ) {
      setError("");
      setUsingRender(true);
      setPeaks(renderedPeaksRef.current);
      return;
    }
    const job = ++jobRef.current;
    halt();
    phaseRef.current = "busy";
    setPhase("busy");
    setError("");
    const reuseRendered = renderedRef.current && renderedSpeedRef.current === nextSpeed;
    setBusyLabel(reuseRendered ? `Encoding ${formatLabel}... 1%` : "Converting... 1%");
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      let rendered = reuseRendered ? renderedRef.current! : null;
      if (!rendered) {
        rendered = await renderAtSpeed(original, nextSpeed, (ratio) => {
          if (job !== jobRef.current) return;
          const pct = Math.min(70, Math.max(1, Math.round(ratio * 70)));
          setBusyLabel(`Converting... ${pct}%`);
        });
        if (job !== jobRef.current) return;
      }
      const encodeStart = reuseRendered ? 1 : 70;
      const encodeSpan = reuseRendered ? 98 : 29;
      const blob = await encodeBuffer(rendered, nextFormat, (ratio) => {
        if (job !== jobRef.current) return;
        const pct = Math.min(99, encodeStart + Math.round(ratio * encodeSpan));
        setBusyLabel(`Encoding ${formatLabel}... ${pct}%`);
      });
      if (job !== jobRef.current) return;
      if (outputRef.current) URL.revokeObjectURL(outputRef.current.url);
      const next: OutputFile = {
        speed: nextSpeed,
        format: nextFormat,
        url: URL.createObjectURL(blob),
        name: outputFileName(fileRef.current?.name ?? "audio", nextSpeed, nextFormat),
      };
      outputRef.current = next;
      renderedRef.current = rendered;
      renderedSpeedRef.current = nextSpeed;
      const nextPeaks = reuseRendered && renderedPeaksRef.current.length ? renderedPeaksRef.current : peaksFromBuffer(rendered);
      renderedPeaksRef.current = nextPeaks;
      setPeaks(nextPeaks);
      setUsingRender(true);
      setOutput(next);
      engRef.current.offset = 0;
      engRef.current.buffer = rendered;
      engRef.current.rate = 1;
      setBusyLabel("Converting... 100%");
      phaseRef.current = "ready";
      setPhase("ready");
      publishClock();
    } catch (err) {
      if (job !== jobRef.current) return;
      const nextPhase = originalRef.current ? "ready" : "idle";
      phaseRef.current = nextPhase;
      setPhase(nextPhase);
      setError(err instanceof Error ? err.message : "Conversion failed.");
    }
  }

  async function togglePlay() {
    const eng = engRef.current;
    if (eng.playing) {
      if (eng.ctx && eng.buffer) {
        const pos = eng.offset + (eng.ctx.currentTime - eng.startedAt) * eng.rate;
        eng.offset = Math.min(eng.buffer.duration, Math.max(0, pos));
      }
      halt();
      publishClock();
      return;
    }
    const nextSpeed = speedRef.current;
    const original = originalRef.current;
    if (!original || nextSpeed === 0 || phase !== "ready") return;
    const usingRendered = Boolean(renderedRef.current && renderedSpeedRef.current === nextSpeed);
    if (nextSpeed < 0 && !usingRendered && !reversedRef.current) {
      reversedRef.current = reversedCopy(original);
    }
    const target = peekTarget(nextSpeed);
    if (!target) return;
    const ctx = getAudioContext();
    await ctx.resume();
    if (eng.offset >= target.buffer.duration - 0.02) eng.offset = 0;
    const src = ctx.createBufferSource();
    src.buffer = target.buffer;
    src.playbackRate.value = target.rate;
    src.connect(ctx.destination);
    src.onended = () => {
      if (eng.source !== src) return;
      eng.source = null;
      eng.playing = false;
      eng.offset = eng.buffer?.duration ?? 0;
      setPlaying(false);
      publishClock();
    };
    const startAt = Math.min(eng.offset, Math.max(0, target.buffer.duration - 0.01));
    src.start(0, startAt);
    eng.source = src;
    eng.ctx = ctx;
    eng.buffer = target.buffer;
    eng.rate = target.rate;
    eng.offset = startAt;
    eng.startedAt = ctx.currentTime;
    eng.playing = true;
    setPlaying(true);
  }

  function seekRatio(ratio: number) {
    const target = peekTarget(speedRef.current);
    if (!target || phase !== "ready") return;
    const wasPlaying = engRef.current.playing;
    halt();
    engRef.current.offset = Math.min(1, Math.max(0, ratio)) * target.buffer.duration;
    publishClock();
    if (wasPlaying) void togglePlay();
  }

  function onDrop(event: ReactDragEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void loadFile(file);
  }

  const busy = phase === "busy";
  const canConvert = Boolean(fileInfo) && phase === "ready" && speed !== 0;
  const canPlay = phase === "ready" && speed !== 0 && peaks.length > 0;
  const downloadReady = Boolean(output && output.speed === speed && output.format === outputFormat);
  const showStage = Boolean(fileInfo) && (busy || peaks.length > 0 || usingRender);

  return (
    <main className="app">
      <header className="topbar">
        <div>
          <h1 className="brand-name">thisisummam</h1>
          <p className="brand-sub">Audio Playback Speed Changer</p>
        </div>

        <div className="controls">
          <span className="convert-label">Convert to</span>
          <div className="format-switch" role="group" aria-label="Output format">
            {OUTPUT_FORMAT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={busy}
                aria-pressed={outputFormat === opt.id}
                title={opt.description}
                onClick={() => chooseOutputFormat(opt.id)}
                className={`format-btn ${outputFormat === opt.id ? "is-active" : ""}`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="theme-switch" role="group" aria-label="Theme">
            <span
              className={`theme-thumb ${theme === "light" ? "is-light" : ""}`}
              aria-hidden="true"
            />
            <button
              type="button"
              aria-label="Dark theme"
              aria-pressed={theme === "dark"}
              onClick={(event) => chooseTheme("dark", event)}
              className={`theme-btn ${theme === "dark" ? "is-active" : ""}`}
            >
              <Moon />
            </button>
            <button
              type="button"
              aria-label="Light theme"
              aria-pressed={theme === "light"}
              onClick={(event) => chooseTheme("light", event)}
              className={`theme-btn ${theme === "light" ? "is-active" : ""}`}
            >
              <Sun />
            </button>
          </div>
        </div>
      </header>

      <section className="stage">
        <div className="panel">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragEnter={(event) => {
              if (!Array.from(event.dataTransfer.types).includes("Files")) return;
              event.preventDefault();
              dragDepth.current += 1;
              setDragging(true);
            }}
            onDragOver={(event) => {
              if (!Array.from(event.dataTransfer.types).includes("Files")) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(0, dragDepth.current - 1);
              if (dragDepth.current === 0) setDragging(false);
            }}
            onDrop={onDrop}
            className={`dropzone ${dragging ? "is-hot" : ""}`}
          >
            <span className="file-glyph">
              <FileUp size={62} strokeWidth={1.5} />
              <span className="plus-badge">
                <Plus size={14} strokeWidth={2.5} />
              </span>
            </span>
            <p className="drop-title">Drag &amp; drop audio file here</p>
            <p className="browse-line">or Browse File</p>
            <p className="file-meta">WAV, MP3, FLAC, OGG, OPUS, AAC, AIFF, DSD, DTS, Dolby, ADPCM, game audio &amp; more</p>
          </button>
          <input
            ref={inputRef}
            type="file"
            accept={AUDIO_ACCEPT}
            className="file-input"
            aria-label="Browse audio file"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void loadFile(file);
            }}
          />
          {fileInfo && (
            <div className="file-bar">
              <p className="file-bar-name" title={fileInfo.name}>
                {fileInfo.name} ({formatBytes(fileInfo.size)})
              </p>
              <button
                type="button"
                onClick={clearFile}
                aria-label="Remove audio file"
                className="icon-pill-btn"
              >
                <X size={18} />
              </button>
            </div>
          )}
        </div>

        <div className="panel">
          <div className="output">
            <h2 className="output-title">Adjust Playback Speed</h2>

            <div className="speed-readout">
              <p className={`speed-num ${speed === 0 ? "is-danger" : ""}`}>
                {formatSpeed(speed)}
              </p>
              <p className="speed-mode">{modeLabel(speed)}</p>
            </div>

            <div className="speed-control">
              <div className="speed-slider-wrap">
                <div className="speed-track-bg">
                  <span
                    className="speed-track-fill"
                    style={{ width: `${speedRatio(speed) * 100}%` }}
                  />
                </div>
                <input
                  className="speed-range"
                  type="range"
                  min={-5}
                  max={5}
                  step={0.1}
                  value={speed}
                  disabled={busy}
                  aria-label="Playback speed"
                  aria-valuetext={`${formatSpeed(speed)}, ${modeLabel(speed)}`}
                  onChange={(event) => applySpeed(Number(event.target.value))}
                  onDoubleClick={() => applySpeed(1)}
                />
              </div>

              <div className="speed-ticks">
                <span className="speed-tick-min">-5.0x</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => applySpeed(1)}
                  className="speed-tick-reset"
                  aria-label="Reset playback speed to 1.0x normal"
                >
                  <span style={{ display: "block" }}>1.0x</span>
                  <span style={{ display: "block" }}>Normal</span>
                </button>
                <span className="speed-tick-max">+5.0x</span>
              </div>
            </div>

            <p className="speed-hint">
              Below zero plays in reverse. Pitch changes with speed. Output format: {outputFormat.toUpperCase()}.
            </p>
          </div>
        </div>
      </section>

      {error && (
        <p role="alert" className="error-banner">
          {error}
        </p>
      )}

      {showStage && (
        <section className="progress-card" aria-live="polite">
          {(busy || (!busy && usingRender && output)) && (
            <div className="progress-row">
              {busy && (
                <p className="progress-label">
                  <Spinner />
                  <span>{busyLabel}</span>
                </p>
              )}
              {!busy && usingRender && output && (
                <p className="progress-label">
                  <Check size={18} color="var(--active-ring)" />
                  <span>Converted · {formatSpeed(output.speed)} · {output.format.toUpperCase()}</span>
                </p>
              )}
            </div>
          )}

          {peaks.length > 0 && (
            <>
              <div
                className="wave-well"
                role="slider"
                aria-label="Playback position"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(metrics().ratio * 100)}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight") seekRatio(metrics().ratio + 0.02);
                  if (event.key === "ArrowLeft") seekRatio(metrics().ratio - 0.02);
                }}
                onPointerDown={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  seekRatio((event.clientX - rect.left) / rect.width);
                }}
              >
                <canvas ref={canvasRef} className="wave-canvas" />
              </div>

              <div className="progress-row">
                <button
                  type="button"
                  className="format-btn"
                  disabled={!canPlay}
                  onClick={() => void togglePlay()}
                >
                  {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
                  <span>Play/Pause</span>
                </button>
                <p className="file-meta" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {clock}
                </p>
              </div>
            </>
          )}
        </section>
      )}

      <div className="actions">
        <button
          type="button"
          className={`action action-convert ${busy && peaks.length > 0 ? "is-busy" : ""}`}
          disabled={!canConvert}
          onClick={() => void convert()}
        >
          {busy && peaks.length > 0 ? "CONVERTING..." : "CONVERT AUDIO"}
          <RefreshCw className={busy && peaks.length > 0 ? "spin" : ""} />
        </button>

        {downloadReady && output ? (
          <a
            className="action action-download is-ready"
            href={output.url}
            download={output.name}
          >
            <Download />
            DOWNLOAD {output.format.toUpperCase()} AUDIO
          </a>
        ) : (
          <button
            type="button"
            disabled
            className="action action-download"
          >
            <Download />
            DOWNLOAD {outputFormat.toUpperCase()} AUDIO
          </button>
        )}
      </div>
    </main>
  );
}