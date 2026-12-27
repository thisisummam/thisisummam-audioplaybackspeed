export type OutputFormat = "mp3" | "wav" | "ogg";

export const DEFAULT_OUTPUT_FORMAT: OutputFormat = "mp3";

export const OUTPUT_FORMAT_OPTIONS: ReadonlyArray<{
  id: OutputFormat;
  label: string;
  mime: string;
  ext: string;
  description: string;
}> = [
  { id: "mp3", label: "MP3", mime: "audio/mpeg", ext: "mp3", description: "192 kbps stereo" },
  { id: "wav", label: "WAV", mime: "audio/wav", ext: "wav", description: "16-bit PCM lossless" },
  { id: "ogg", label: "OGG", mime: "audio/ogg", ext: "ogg", description: "Vorbis Q5" },
];

export function getOutputFormatOption(format: OutputFormat) {
  return OUTPUT_FORMAT_OPTIONS.find((opt) => opt.id === format) ?? OUTPUT_FORMAT_OPTIONS[0];
}

/**
 * All audio and audio-container extensions accepted by the importer:
 * PCM/uncompressed, lossless, lossy, speech/telephony, surround/Dolby/DTS,
 * MIDI/tracker/chiptune, audiobook, and game audio formats.
 */
export const AUDIO_EXTENSIONS = [
  // Uncompressed / PCM / Studio
  ".wav",
  ".wave",
  ".bwf",
  ".bwav",
  ".rf64",
  ".w64",
  ".aiff",
  ".aif",
  ".aifc",
  ".pcm",
  ".lpcm",
  ".raw",
  ".dsf",
  ".dff",
  ".dsd",
  ".au",
  ".snd",
  ".voc",
  ".caf",
  ".mka",
  // Lossless
  ".flac",
  ".alac",
  ".wmal",
  ".ape",
  ".wv",
  ".tta",
  ".aal",
  ".shn",
  ".tak",
  ".ofr",
  ".ofs",
  ".ogx",
  ".ralf",
  // Lossy & Containers
  ".mp3",
  ".mp2",
  ".mp1",
  ".mpa",
  ".aac",
  ".adts",
  ".ogg",
  ".oga",
  ".opus",
  ".wma",
  ".asf",
  ".mpc",
  ".mp+",
  ".mpp",
  ".amr",
  ".awb",
  ".ra",
  ".ram",
  ".rm",
  ".rmvb",
  ".webm",
  ".weba",
  ".m4a",
  ".m4b",
  ".m4r",
  ".mp4",
  ".3gp",
  ".3g2",
  ".3ga",
  // Sony ATRAC / Hi-MD
  ".at3",
  ".aa3",
  ".oma",
  ".omg",
  ".hma",
  // Surround / Cinema / Dolby / DTS
  ".dts",
  ".dtshd",
  ".dtsma",
  ".ac3",
  ".eac3",
  ".ec3",
  ".thd",
  ".truehd",
  ".atmos",
  ".damf",
  ".mlp",
  // Speech / Telephony / ADPCM
  ".spx",
  ".evrc",
  ".qcp",
  ".gsm",
  ".g711",
  ".g722",
  ".g729",
  ".alaw",
  ".al",
  ".ulaw",
  ".ul",
  ".mulaw",
  ".nel",
  ".flv",
  ".adp",
  ".adpcm",
  ".ima",
  ".dvi",
  // MIDI / Tracker / Chiptune
  ".mid",
  ".midi",
  ".kar",
  ".rmi",
  ".mod",
  ".xm",
  ".it",
  ".s3m",
  ".mt2",
  ".mus",
  // Audiobook
  ".aax",
  ".aaxc",
  ".aa",
  // Game Audio
  ".brstm",
  ".bcstm",
  ".bfstm",
  ".bcwav",
  ".bfwav",
  ".cwav",
  ".vag",
  ".adx",
  ".hca",
  ".fsb",
  ".wem",
  ".bank",
  ".uasset",
  ".uexp",
  ".ubulk",
  ".uas",
] as const;

const AUDIO_EXTENSION_SET = new Set<string>(AUDIO_EXTENSIONS);

/** Container extensions browsers sometimes label as video/* even when audio-only. */
const MEDIA_CONTAINER_EXTENSIONS = new Set<string>([
  ".webm",
  ".weba",
  ".mp4",
  ".m4a",
  ".m4b",
  ".m4r",
  ".3gp",
  ".3g2",
  ".3ga",
  ".mka",
  ".asf",
  ".wma",
  ".rm",
  ".rmvb",
  ".flv",
  ".ogx",
  ".ogg",
  ".oga",
]);

export const AUDIO_ACCEPT = ["audio/*", ...AUDIO_EXTENSIONS].join(",");

export function getFileExtension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot).toLowerCase();
}

export function isAudioFile(file: File): boolean {
  const ext = getFileExtension(file.name);
  if (file.type && file.type.startsWith("audio/")) return true;
  if (ext && AUDIO_EXTENSION_SET.has(ext)) {
    if (file.type && (file.type.startsWith("image/") || file.type.startsWith("text/"))) {
      return false;
    }
    if (file.type && file.type.startsWith("video/") && !MEDIA_CONTAINER_EXTENSIONS.has(ext)) {
      return false;
    }
    return true;
  }
  return false;
}

/** Optional explicit FFmpeg input arguments for headerless/raw/elementary audio formats. */
export function getFfmpegFallbackArgs(ext: string): string[] | null {
  switch (ext) {
    case ".pcm":
    case ".lpcm":
    case ".raw":
      return ["-f", "s16le", "-ar", "44100", "-ac", "2"];
    case ".alaw":
    case ".al":
      return ["-f", "alaw", "-ar", "8000", "-ac", "1"];
    case ".ulaw":
    case ".ul":
    case ".mulaw":
      return ["-f", "mulaw", "-ar", "8000", "-ac", "1"];
    case ".g711":
      return ["-f", "mulaw", "-ar", "8000", "-ac", "1"];
    case ".g722":
      return ["-f", "g722"];
    case ".g729":
      return ["-f", "g729"];
    case ".gsm":
      return ["-f", "gsm"];
    case ".dts":
    case ".dtshd":
    case ".dtsma":
      return ["-f", "dts"];
    case ".ac3":
      return ["-f", "ac3"];
    case ".eac3":
    case ".ec3":
      return ["-f", "eac3"];
    case ".thd":
    case ".truehd":
      return ["-f", "truehd"];
    case ".mlp":
      return ["-f", "mlp"];
    case ".aac":
    case ".adts":
      return ["-f", "aac"];
    case ".amr":
    case ".awb":
      return ["-f", "amr"];
    case ".mp1":
    case ".mp2":
    case ".mpa":
    case ".mp3":
      return ["-f", "mp3"];
    case ".spx":
      return ["-f", "ogg"];
    default:
      return null;
  }
}

const DRM_AUDIOBOOK_EXTS = new Set([".aax", ".aaxc", ".aa"]);
const SYNTH_TRACKER_EXTS = new Set([
  ".mid",
  ".midi",
  ".kar",
  ".rmi",
  ".mod",
  ".xm",
  ".it",
  ".s3m",
  ".mt2",
  ".mus",
]);
const PROPRIETARY_GAME_EXTS = new Set([
  ".wem",
  ".bank",
  ".hca",
  ".bcwav",
  ".bfwav",
  ".cwav",
  ".uasset",
  ".uexp",
  ".ubulk",
  ".uas",
  ".adx",
  ".vag",
]);
const UNCOMMON_LOSSLESS_EXTS = new Set([".tak", ".ofr", ".ofs", ".damf", ".atmos"]);

export function getUnsupportedDecodeMessage(fileName: string): string {
  const ext = getFileExtension(fileName);
  if (DRM_AUDIOBOOK_EXTS.has(ext)) {
    return `Audible (${ext.toUpperCase()}) files are usually DRM-protected and cannot be decoded directly in the browser. Convert to a DRM-free MP3/M4B first.`;
  }
  if (SYNTH_TRACKER_EXTS.has(ext)) {
    return `${ext.toUpperCase()} is a MIDI/tracker sequence (not raw audio) and needs a SoundFont or tracker synthesizer that isn't built into FFmpeg.wasm. Export it to WAV/MP3/OGG first.`;
  }
  if (PROPRIETARY_GAME_EXTS.has(ext)) {
    return `This game audio format (${ext.toUpperCase()}) may be proprietary, encrypted, or require a specialized extractor (such as vgmstream) before importing.`;
  }
  if (UNCOMMON_LOSSLESS_EXTS.has(ext)) {
    return `This specialized format (${ext.toUpperCase()}) isn't included in the browser's FFmpeg.wasm build. Convert it to WAV or FLAC first.`;
  }
  return "This audio format couldn't be decoded in the browser. The file may be corrupted, DRM-protected, or use an unsupported codec profile.";
}
