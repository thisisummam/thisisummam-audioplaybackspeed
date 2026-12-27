import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  AlertCircle,
  Check,
  Download,
  FileUp,
  Moon,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  X,
} from "lucide-react";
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
import { buildZipBlob } from "@/lib/audio/zip";

const MAX_FILES = 50;
const MAX_FILE_BYTES = 400 * 1024 * 1024;

type Phase = "idle" | "busy" | "ready";
type Theme = "dark" | "light";
type ItemStatus = "queued" | "processing" | "done" | "error";

type ViewTransitionLike = {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
};
type DocumentWithViewTransition = Document & {
  startViewTransition?: (updateCallback: () => void) => ViewTransitionLike;
};

type OutputFile = {
  speed: number;
  format: OutputFormat;
  url: string;
  name: string;
  blob: Blob;
  size: number;
};

type QueueItem = {
  id: string;
  file: File;
  name: string;
  size: number;
  status: ItemStatus;
  progress: number;
  error: string;
  output: OutputFile | null;
};

type BatchProgress = {
  current: number;
  total: number;
  fileName: string;
  overallRatio: number;
  doneCount: number;
  errorCount: number;
};

type Engine = {
  ctx: AudioContext | null;
  source: AudioBufferSourceNode | null;
  playing: boolean;
  offset: number;
  startedAt: number;
  rate: number;
  buffer: AudioBuffer | null;
};

function Spinner({ size = 24 }: { size?: number }) {
  return (
    <svg className="spin" width={size} height={size} viewBox="0 0 36 36" aria-hidden="true">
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

function MarqueeText({ text, className = "" }: { text: string; className?: string }) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [distance, setDistance] = useState(0);

  useEffect(() => {
    const check = () => {
      const container = containerRef.current;
      const measure = measureRef.current;
      if (!container || !measure) return;
      const extra = measure.scrollWidth - container.clientWidth;
      if (extra > 2) {
        setOverflowing(true);
        setDistance(Math.ceil(measure.scrollWidth + 40));
      } else {
        setOverflowing(false);
        setDistance(0);
      }
    };

    check();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    if (ro && containerRef.current) ro.observe(containerRef.current);
    if (ro && measureRef.current) ro.observe(measureRef.current);
    return () => ro?.disconnect();
  }, [text]);

  const durationSec = Math.max(8, Math.min(28, distance / 34));

  return (
    <span
      ref={containerRef}
      className={`marquee ${overflowing ? "is-scrolling" : ""} ${className}`}
      title={text}
    >
      <span ref={measureRef} className="marquee-measure" aria-hidden="true">
        {text}
      </span>
      {overflowing ? (
        <span
          className="marquee-track"
          style={
            {
              "--marquee-distance": `${distance}px`,
              "--marquee-duration": `${durationSec.toFixed(1)}s`,
            } as CSSProperties
          }
        >
          <span className="marquee-item">{text}</span>
          <span className="marquee-item" aria-hidden="true">
            {text}
          </span>
        </span>
      ) : (
        <span className="marquee-static">{text}</span>
      )}
    </span>
  );
}

function isOutputCurrent(output: OutputFile | null, speed: number, format: OutputFormat): boolean {
  return Boolean(output && output.speed === speed && output.format === format);
}

function makeQueueId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `q_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Converter() {
  const [theme, setTheme] = useState<Theme>("dark");
  const [speed, setSpeed] = useState(1);
  const [outputFormat, setOutputFormat] = useState<OutputFormat>(DEFAULT_OUTPUT_FORMAT);
  const [phase, setPhase] = useState<Phase>("idle");
  const [busyLabel, setBusyLabel] = useState("Reading audio...");
  const [items, setItems] = useState<QueueItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [usingRender, setUsingRender] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null);
  const [zipping, setZipping] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [playing, setPlaying] = useState(false);
  const [clock, setClock] = useState("00:00 / 00:00");
  const [dragging, setDragging] = useState(false);

  const speedRef = useRef(speed);
  const outputFormatRef = useRef(outputFormat);
  const itemsRef = useRef<QueueItem[]>(items);
  const activeIdRef = useRef<string | null>(activeId);
  const phaseRef = useRef(phase);
  const originalRef = useRef<AudioBuffer | null>(null);
  const originalIdRef = useRef<string | null>(null);
  const reversedRef = useRef<AudioBuffer | null>(null);
  const renderedRef = useRef<AudioBuffer | null>(null);
  const renderedIdRef = useRef<string | null>(null);
  const renderedSpeedRef = useRef<number | null>(null);
  const sourcePeaksRef = useRef<number[]>([]);
  const renderedPeaksRef = useRef<number[]>([]);
  const peaksRef = useRef<number[]>([]);
  const jobRef = useRef(0);
  const batchCancelRef = useRef(false);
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
  itemsRef.current = items;
  activeIdRef.current = activeId;
  phaseRef.current = phase;
  peaksRef.current = peaks;

  function peekTarget(nextSpeed: number): { buffer: AudioBuffer; rate: number } | null {
    const original = originalRef.current;
    if (!original || nextSpeed === 0 || originalIdRef.current !== activeIdRef.current) return null;
    if (
      renderedRef.current &&
      renderedIdRef.current === activeIdRef.current &&
      renderedSpeedRef.current === nextSpeed
    ) {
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
      offset = Math.min(
        buffer.duration,
        eng.offset + (eng.ctx.currentTime - eng.startedAt) * eng.rate,
      );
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
      for (const item of itemsRef.current) {
        if (item.output) URL.revokeObjectURL(item.output.url);
      }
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

  function resetPreviewBuffers() {
    originalRef.current = null;
    originalIdRef.current = null;
    reversedRef.current = null;
    renderedRef.current = null;
    renderedIdRef.current = null;
    renderedSpeedRef.current = null;
    sourcePeaksRef.current = [];
    renderedPeaksRef.current = [];
    setPeaks([]);
    setUsingRender(false);
    setClock("00:00 / 00:00");
    engRef.current.offset = 0;
    engRef.current.buffer = null;
  }

  function patchItem(id: string, patch: Partial<QueueItem>) {
    const next = itemsRef.current.map((item) => (item.id === id ? { ...item, ...patch } : item));
    itemsRef.current = next;
    setItems(next);
  }

  function updateItemOutput(id: string, output: OutputFile | null) {
    const next = itemsRef.current.map((item) => {
      if (item.id !== id) return item;
      if (item.output && item.output.url !== output?.url) {
        URL.revokeObjectURL(item.output.url);
      }
      return { ...item, output };
    });
    itemsRef.current = next;
    setItems(next);
  }

  function clearAllFiles() {
    batchCancelRef.current = true;
    jobRef.current += 1;
    halt();
    for (const item of itemsRef.current) {
      if (item.output) URL.revokeObjectURL(item.output.url);
    }
    itemsRef.current = [];
    setItems([]);
    activeIdRef.current = null;
    setActiveId(null);
    resetPreviewBuffers();
    setBatchProgress(null);
    setError("");
    setNotice("");
    setPhase("idle");
    phaseRef.current = "idle";
    if (inputRef.current) inputRef.current.value = "";
  }

  function removeItem(id: string) {
    if (phaseRef.current === "busy") return;
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target) return;
    if (target.output) URL.revokeObjectURL(target.output.url);

    const remaining = itemsRef.current.filter((item) => item.id !== id);
    itemsRef.current = remaining;
    setItems(remaining);
    setError("");
    setNotice("");

    if (remaining.length === 0) {
      jobRef.current += 1;
      halt();
      activeIdRef.current = null;
      setActiveId(null);
      resetPreviewBuffers();
      setBatchProgress(null);
      setPhase("idle");
      phaseRef.current = "idle";
      return;
    }

    if (activeIdRef.current === id) {
      void selectPreviewItem(remaining[0]);
    }
  }

  async function selectPreviewItem(item: QueueItem) {
    if (phaseRef.current === "busy") return;
    const job = ++jobRef.current;
    halt();
    activeIdRef.current = item.id;
    setActiveId(item.id);
    resetPreviewBuffers();
    setError("");
    phaseRef.current = "busy";
    setPhase("busy");
    setBusyLabel(`Reading ${item.name}...`);

    try {
      const buffer = await decodeAudioFile(item.file, (label, ratio) => {
        if (job !== jobRef.current) return;
        const pct = Math.round(ratio * 100);
        setBusyLabel(
          pct > 0 && pct < 100 ? `${label.replace(/\.\.\.$/, "")}... ${pct}%` : label,
        );
      });
      if (job !== jobRef.current) return;
      originalRef.current = buffer;
      originalIdRef.current = item.id;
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
      patchItem(item.id, {
        status: "error",
        error: err instanceof Error ? err.message : "Couldn't read this file.",
      });
      phaseRef.current = "ready";
      setPhase("ready");
      setError(
        `Couldn't preview "${item.name}": ${err instanceof Error ? err.message : "Unsupported file."}`,
      );
    }
  }

  async function addFiles(fileList: FileList | File[]) {
    if (phaseRef.current === "busy") return;
    const incoming = Array.from(fileList);
    if (!incoming.length) return;

    const current = itemsRef.current;
    const remainingSlots = MAX_FILES - current.length;
    setError("");
    setNotice("");

    if (remainingSlots <= 0) {
      setError(`Maximum ${MAX_FILES} files reached. Remove some files or click Clear All first.`);
      return;
    }

    const accepted: QueueItem[] = [];
    let skippedUnsupported = 0;
    let skippedTooLarge = 0;
    let skippedLimit = 0;

    for (const file of incoming) {
      if (!isAudioFile(file)) {
        skippedUnsupported += 1;
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        skippedTooLarge += 1;
        continue;
      }
      if (accepted.length >= remainingSlots) {
        skippedLimit += 1;
        continue;
      }
      accepted.push({
        id: makeQueueId(),
        file,
        name: file.name,
        size: file.size,
        status: "queued",
        progress: 0,
        error: "",
        output: null,
      });
    }

    const notices: string[] = [];
    if (skippedLimit > 0) {
      notices.push(`Maximum ${MAX_FILES} files at once (${skippedLimit} extra file(s) skipped).`);
    }
    if (skippedUnsupported > 0) {
      notices.push(`${skippedUnsupported} unsupported non-audio file(s) skipped.`);
    }
    if (skippedTooLarge > 0) {
      notices.push(`${skippedTooLarge} file(s) over 400 MB skipped.`);
    }

    if (!accepted.length) {
      setError(
        notices.join(" ") ||
          "Only audio files are supported (MP3, WAV, FLAC, OGG, Opus, AAC, AIFF, DSD, DTS, Dolby, game audio, etc.).",
      );
      return;
    }

    if (notices.length) setNotice(notices.join(" "));

    const nextItems = [...current, ...accepted];
    itemsRef.current = nextItems;
    setItems(nextItems);
    setBatchProgress(null);

    if (!activeIdRef.current || current.length === 0) {
      await selectPreviewItem(accepted[0]);
    } else if (phaseRef.current === "idle") {
      phaseRef.current = "ready";
      setPhase("ready");
    }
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

    const match =
      renderedIdRef.current === activeIdRef.current &&
      renderedSpeedRef.current === next &&
      Boolean(renderedRef.current);
    setUsingRender(match);
    if (match) {
      setPeaks(renderedPeaksRef.current);
    } else if (sourcePeaksRef.current.length) {
      const src = sourcePeaksRef.current;
      setPeaks(next < 0 ? [...src].reverse() : src);
    }
    publishClock();
  }

  function chooseOutputFormat(nextFormat: OutputFormat) {
    if (nextFormat === outputFormatRef.current || phaseRef.current === "busy") return;
    setOutputFormat(nextFormat);
    outputFormatRef.current = nextFormat;
    setError("");
  }

  function cancelBatch() {
    batchCancelRef.current = true;
    setBusyLabel("Canceling after current file...");
  }

  async function convertAll() {
    const queue = itemsRef.current;
    const nextSpeed = speedRef.current;
    const nextFormat = outputFormatRef.current;
    const formatLabel = nextFormat.toUpperCase();

    if (!queue.length || phaseRef.current === "busy") return;
    if (nextSpeed === 0) {
      setError("0.0x is silent. Move the slider off zero.");
      return;
    }

    const targets = queue.filter(
      (item) => !isOutputCurrent(item.output, nextSpeed, nextFormat),
    );
    if (!targets.length) {
      setError("");
      setNotice("All files are already converted with the current speed and format.");
      return;
    }

    const job = ++jobRef.current;
    batchCancelRef.current = false;
    halt();
    phaseRef.current = "busy";
    setPhase("busy");
    setError("");
    setNotice("");

    let doneCount = 0;
    let errorCount = 0;
    const total = targets.length;

    const updateBatch = (index: number, fileName: string, itemRatio: number) => {
      if (job !== jobRef.current) return;
      const overallRatio = Math.min(1, (index + itemRatio) / total);
      setBatchProgress({
        current: index + 1,
        total,
        fileName,
        overallRatio,
        doneCount,
        errorCount,
      });
    };

    try {
      for (let i = 0; i < total; i++) {
        if (batchCancelRef.current || job !== jobRef.current) break;

        const target = targets[i];
        const isActive = target.id === activeIdRef.current;

        patchItem(target.id, { status: "processing", progress: 1, error: "" });
        setBusyLabel(
          total === 1
            ? `Converting... 1%`
            : `Converting ${i + 1} / ${total} · ${target.name} (1%)`,
        );
        updateBatch(i, target.name, 0.01);
        await new Promise((resolve) => setTimeout(resolve, 0));

        try {
          const canReuseOriginal =
            isActive && originalRef.current && originalIdRef.current === target.id;
          const canReuseRendered =
            isActive &&
            renderedRef.current &&
            renderedIdRef.current === target.id &&
            renderedSpeedRef.current === nextSpeed;

          let rendered: AudioBuffer | null = canReuseRendered ? renderedRef.current! : null;

          if (!rendered) {
            let sourceBuffer: AudioBuffer;
            if (canReuseOriginal) {
              sourceBuffer = originalRef.current!;
            } else {
              sourceBuffer = await decodeAudioFile(target.file, (_label, ratio) => {
                if (job !== jobRef.current) return;
                const pct = Math.min(25, Math.max(1, Math.round(ratio * 25)));
                patchItem(target.id, { progress: pct });
                setBusyLabel(
                  total === 1
                    ? `Reading audio... ${pct}%`
                    : `Reading ${i + 1} / ${total} · ${target.name} (${pct}%)`,
                );
                updateBatch(i, target.name, pct / 100);
              });
              if (job !== jobRef.current) break;
              if (isActive) {
                originalRef.current = sourceBuffer;
                originalIdRef.current = target.id;
                const srcPeaks = peaksFromBuffer(sourceBuffer);
                sourcePeaksRef.current = srcPeaks;
                setPeaks(nextSpeed < 0 ? [...srcPeaks].reverse() : srcPeaks);
              }
            }

            const renderStart = canReuseOriginal ? 1 : 25;
            const renderSpan = canReuseOriginal ? 69 : 45;
            rendered = await renderAtSpeed(sourceBuffer, nextSpeed, (ratio) => {
              if (job !== jobRef.current) return;
              const pct = Math.min(70, Math.max(renderStart, renderStart + Math.round(ratio * renderSpan)));
              patchItem(target.id, { progress: pct });
              setBusyLabel(
                total === 1
                  ? `Converting... ${pct}%`
                  : `Converting ${i + 1} / ${total} · ${target.name} (${pct}%)`,
              );
              updateBatch(i, target.name, pct / 100);
            });
            if (job !== jobRef.current) break;
          }

          const encodeStart = canReuseRendered ? 1 : 70;
          const encodeSpan = canReuseRendered ? 98 : 29;
          const blob = await encodeBuffer(rendered, nextFormat, (ratio) => {
            if (job !== jobRef.current) return;
            const pct = Math.min(99, encodeStart + Math.round(ratio * encodeSpan));
            patchItem(target.id, { progress: pct });
            setBusyLabel(
              total === 1
                ? `Encoding ${formatLabel}... ${pct}%`
                : `Encoding ${formatLabel} ${i + 1} / ${total} · ${target.name} (${pct}%)`,
            );
            updateBatch(i, target.name, pct / 100);
          });
          if (job !== jobRef.current) break;

          const outFile: OutputFile = {
            speed: nextSpeed,
            format: nextFormat,
            url: URL.createObjectURL(blob),
            name: outputFileName(target.name, nextSpeed, nextFormat),
            blob,
            size: blob.size,
          };
          updateItemOutput(target.id, outFile);
          patchItem(target.id, { status: "done", progress: 100, error: "" });
          doneCount += 1;

          if (isActive) {
            renderedRef.current = rendered;
            renderedIdRef.current = target.id;
            renderedSpeedRef.current = nextSpeed;
            const nextPeaks =
              canReuseRendered && renderedPeaksRef.current.length
                ? renderedPeaksRef.current
                : peaksFromBuffer(rendered);
            renderedPeaksRef.current = nextPeaks;
            setPeaks(nextPeaks);
            setUsingRender(true);
            engRef.current.offset = 0;
            engRef.current.buffer = rendered;
            engRef.current.rate = 1;
            publishClock();
          }
          // Non-active AudioBuffer references go out of scope here to keep memory low for 50 files.
          updateBatch(i, target.name, 1);
        } catch (err) {
          errorCount += 1;
          patchItem(target.id, {
            status: "error",
            progress: 0,
            error: err instanceof Error ? err.message : "Conversion failed.",
          });
          updateBatch(i, target.name, 1);
        }
      }

      if (job !== jobRef.current) return;

      if (batchCancelRef.current) {
        setNotice(`Canceled. ${doneCount} converted, ${errorCount} failed.`);
        // Revert any item left in processing back to queued
        for (const item of itemsRef.current) {
          if (item.status === "processing") {
            patchItem(item.id, { status: item.output ? "done" : "queued", progress: item.output ? 100 : 0 });
          }
        }
      } else if (errorCount > 0 && doneCount === 0) {
        setError(
          total === 1
            ? itemsRef.current.find((x) => x.id === targets[0].id)?.error || "Conversion failed."
            : `All ${errorCount} file(s) failed to convert. Check the red items in the queue.`,
        );
      } else if (errorCount > 0) {
        setNotice(`Finished: ${doneCount} converted, ${errorCount} failed.`);
      } else if (total > 1) {
        setNotice(`All ${doneCount} files converted to ${formatLabel} at ${formatSpeed(nextSpeed)}.`);
      }

      setBatchProgress(null);
      phaseRef.current = "ready";
      setPhase("ready");
    } finally {
      batchCancelRef.current = false;
    }
  }

  async function downloadAllConverted() {
    const ready = itemsRef.current.filter((item) =>
      isOutputCurrent(item.output, speedRef.current, outputFormatRef.current),
    );
    if (!ready.length || zipping) return;

    if (ready.length === 1 && ready[0].output) {
      const link = document.createElement("a");
      link.href = ready[0].output.url;
      link.download = ready[0].output.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      return;
    }

    setZipping(true);
    setError("");
    try {
      const zipBlob = await buildZipBlob(
        ready.map((item) => ({
          name: item.output!.name,
          blob: item.output!.blob,
        })),
      );
      const speedTag = formatSpeed(speedRef.current).replace(/[^\d.-]/g, "");
      const zipName = `thisisummam_audio_${speedTag}x_${ready.length}files.zip`;
      triggerBlobDownload(zipBlob, zipName);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create ZIP archive.");
    } finally {
      setZipping(false);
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
    const usingRendered = Boolean(
      renderedRef.current &&
        renderedIdRef.current === activeIdRef.current &&
        renderedSpeedRef.current === nextSpeed,
    );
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
    if (event.dataTransfer.files?.length) {
      void addFiles(event.dataTransfer.files);
    }
  }

  const busy = phase === "busy";
  const hasFiles = items.length > 0;
  const totalBytes = items.reduce((sum, item) => sum + item.size, 0);
  const currentReadyItems = items.filter((item) =>
    isOutputCurrent(item.output, speed, outputFormat),
  );
  const pendingCount = items.length - currentReadyItems.length;
  const activeItem = items.find((item) => item.id === activeId) ?? null;
  const canConvert = hasFiles && phase === "ready" && speed !== 0;
  const canPlay = phase === "ready" && speed !== 0 && peaks.length > 0;
  const downloadReady = currentReadyItems.length > 0 && !busy;
  const showStage = hasFiles && (busy || peaks.length > 0 || usingRender || currentReadyItems.length > 0);
  const isBatchBusy = busy && batchProgress !== null;

  const convertButtonLabel = (() => {
    if (isBatchBusy && batchProgress.total > 1) {
      return `CONVERTING ${batchProgress.current}/${batchProgress.total}...`;
    }
    if (busy && (peaks.length > 0 || batchProgress !== null)) {
      return "CONVERTING...";
    }
    if (items.length > 1) {
      return pendingCount > 0 && pendingCount < items.length
        ? `CONVERT REMAINING (${pendingCount})`
        : `CONVERT ALL (${items.length})`;
    }
    return "CONVERT AUDIO";
  })();

  const downloadButtonLabel = (() => {
    if (zipping) return "PREPARING ZIP...";
    if (currentReadyItems.length > 1) {
      return `DOWNLOAD ALL ZIP (${currentReadyItems.length})`;
    }
    return `DOWNLOAD ${outputFormat.toUpperCase()} AUDIO`;
  })();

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
            disabled={busy}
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
            className={`dropzone ${hasFiles ? "is-compact" : ""} ${dragging ? "is-hot" : ""}`}
          >
            <span className="file-glyph">
              <FileUp size={hasFiles ? 42 : 62} strokeWidth={1.5} />
              <span className="plus-badge">
                <Plus size={14} strokeWidth={2.5} />
              </span>
            </span>
            <p className="drop-title">
              {hasFiles ? "Add more audio files" : "Drag & drop audio files here"}
            </p>
            <p className="browse-line">
              {hasFiles
                ? `${items.length} / ${MAX_FILES} queued · Browse Files`
                : `or Browse Files (max ${MAX_FILES})`}
            </p>
            {!hasFiles && (
              <p className="file-meta">
                WAV, MP3, FLAC, OGG, OPUS, AAC, AIFF, DSD, DTS, Dolby, ADPCM, game audio &amp; more
              </p>
            )}
          </button>

          <input
            ref={inputRef}
            type="file"
            multiple
            accept={AUDIO_ACCEPT}
            className="file-input"
            aria-label="Browse audio files"
            onChange={(event) => {
              if (event.target.files?.length) {
                void addFiles(event.target.files);
              }
              event.target.value = "";
            }}
          />

          {hasFiles && (
            <div className="queue-shell">
              <div className="queue-head">
                <span className="queue-count">
                  {items.length} / {MAX_FILES} files · {formatBytes(totalBytes)}
                  {currentReadyItems.length > 0 && ` · ${currentReadyItems.length} ready`}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={clearAllFiles}
                  className="queue-clear-btn"
                  aria-label="Clear all files"
                >
                  <Trash2 size={14} />
                  <span>Clear All</span>
                </button>
              </div>

              <ul className="queue-list" aria-label="Audio file queue">
                {items.map((item, idx) => {
                  const isActive = item.id === activeId;
                  const readyNow = isOutputCurrent(item.output, speed, outputFormat);
                  const staleOutput = Boolean(item.output && !readyNow);
                  return (
                    <li
                      key={item.id}
                      className={`queue-item ${isActive ? "is-active" : ""} ${item.status === "error" ? "is-error" : ""}`}
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void selectPreviewItem(item)}
                        className="queue-select"
                        title={item.error || item.name}
                      >
                        <span className="queue-status" aria-hidden="true">
                          {item.status === "processing" ? (
                            <Spinner size={16} />
                          ) : item.status === "error" ? (
                            <AlertCircle size={16} />
                          ) : readyNow ? (
                            <Check size={16} />
                          ) : (
                            <span className="queue-idx">{idx + 1}</span>
                          )}
                        </span>
                        <span className="queue-meta">
                          <MarqueeText text={item.name} className="queue-name" />
                          <span className="queue-sub">
                            {formatBytes(item.size)}
                            {item.status === "processing" && ` · ${item.progress}%`}
                            {readyNow && item.output && ` · Done (${formatBytes(item.output.size)})`}
                            {staleOutput && " · Settings changed"}
                            {item.status === "error" && item.error && ` · ${item.error}`}
                          </span>
                        </span>
                      </button>

                      <div className="queue-actions">
                        {readyNow && item.output && (
                          <a
                            href={item.output.url}
                            download={item.output.name}
                            className="icon-pill-btn"
                            aria-label={`Download ${item.output.name}`}
                            title={`Download ${item.output.name}`}
                          >
                            <Download size={16} />
                          </a>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => removeItem(item.id)}
                          className="icon-pill-btn"
                          aria-label={`Remove ${item.name}`}
                          title={`Remove ${item.name}`}
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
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
              Below zero plays in reverse. Pitch changes with speed. Output format:{" "}
              {outputFormat.toUpperCase()}. Applies to all queued files.
            </p>
          </div>
        </div>
      </section>

      {error && (
        <p role="alert" className="error-banner">
          {error}
        </p>
      )}
      {notice && !error && (
        <p role="status" className="notice-banner">
          {notice}
        </p>
      )}

      {showStage && (
        <section className="progress-card" aria-live="polite">
          {(busy || (!busy && currentReadyItems.length > 0)) && (
            <div className="progress-row">
              {busy && (
                <p className="progress-label">
                  <Spinner />
                  <span className="progress-text">{busyLabel}</span>
                </p>
              )}
              {!busy && currentReadyItems.length > 0 && (
                <p className="progress-label">
                  <Check size={18} color="var(--active-ring)" />
                  <span>
                    {currentReadyItems.length === 1
                      ? `Converted · ${formatSpeed(speed)} · ${outputFormat.toUpperCase()}`
                      : `Converted ${currentReadyItems.length} / ${items.length} files · ${formatSpeed(speed)} · ${outputFormat.toUpperCase()}`}
                  </span>
                </p>
              )}
              {isBatchBusy && batchProgress.total > 1 && (
                <button type="button" onClick={cancelBatch} className="queue-clear-btn">
                  <X size={14} />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          )}

          {isBatchBusy && batchProgress.total > 1 && (
            <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(batchProgress.overallRatio * 100)}>
              <span
                className="progress-fill"
                style={{ width: `${Math.round(batchProgress.overallRatio * 100)}%` }}
              />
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

              <div className="progress-row preview-controls">
                <button
                  type="button"
                  className={`format-btn play-btn ${playing ? "is-playing" : ""}`}
                  disabled={!canPlay}
                  onClick={() => void togglePlay()}
                >
                  <span className="play-icon-wrap" aria-hidden="true">
                    {playing ? (
                      <Pause size={18} strokeWidth={2.4} fill="currentColor" />
                    ) : (
                      <Play size={18} strokeWidth={2.4} fill="currentColor" className="icon-play-glyph" />
                    )}
                  </span>
                  <span>Play/Pause</span>
                </button>
                <p className="file-meta preview-clock">{clock}</p>
              </div>

              {activeItem && (
                <div className="preview-title-row">
                  <MarqueeText text={activeItem.name} className="preview-track-title" />
                </div>
              )}
            </>
          )}
        </section>
      )}

      <div className="actions">
        <button
          type="button"
          className={`action action-convert ${busy && (peaks.length > 0 || batchProgress !== null) ? "is-busy" : ""}`}
          disabled={!canConvert}
          onClick={() => void convertAll()}
        >
          {convertButtonLabel}
          <RefreshCw
            className={busy && (peaks.length > 0 || batchProgress !== null) ? "spin" : ""}
          />
        </button>

        <button
          type="button"
          disabled={!downloadReady || zipping}
          onClick={() => void downloadAllConverted()}
          className={`action action-download ${downloadReady ? "is-ready" : ""}`}
        >
          <Download />
          {downloadButtonLabel}
        </button>
      </div>
    </main>
  );
}