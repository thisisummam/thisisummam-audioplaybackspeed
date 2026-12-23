export type EncoderChoice = {
  codec: string;
  hardwareAcceleration: "prefer-hardware" | "prefer-software";
  bitrateMode: "variable" | "constant";
  latencyMode: "quality";
  bitrate: number;
  width: number;
  height: number;
  framerate: number;
  note: string | null;
  engineLabel: string;
};

const CODECS = [
  "avc1.640034",
  "avc1.640033",
  "avc1.640032",
  "avc1.64002a",
  "avc1.640028",
  "avc1.64001f",
  "avc1.4d0034",
  "avc1.4d002a",
  "avc1.4d0028",
  "avc1.4d001f",
  "avc1.420034",
  "avc1.42001f",
  "avc1.42E01E",
  "avc1.42001E",
];

export function webCodecsAvailable(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
}

function asConfig(config: VideoEncoderConfig): VideoEncoderConfig {
  return config;
}

export async function chooseEncoder(opts: {
  width: number;
  height: number;
  fps: number;
  bitrate: number;
}): Promise<EncoderChoice | null> {
  if (!webCodecsAvailable()) return null;

  const attempts: Array<{
    codec: string;
    hardwareAcceleration: "prefer-hardware" | "prefer-software";
    bitrateMode: "variable" | "constant";
  }> = [];
  for (const hardwareAcceleration of ["prefer-hardware", "prefer-software"] as const) {
    for (const bitrateMode of ["variable", "constant"] as const) {
      for (const codec of CODECS) {
        attempts.push({ codec, hardwareAcceleration, bitrateMode });
      }
    }
  }

  for (const attempt of attempts) {
    const config = asConfig({
      codec: attempt.codec,
      width: opts.width,
      height: opts.height,
      bitrate: opts.bitrate,
      framerate: opts.fps,
      hardwareAcceleration: attempt.hardwareAcceleration,
      latencyMode: "quality",
      bitrateMode: attempt.bitrateMode,
      avc: { format: "avc" },
    });
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (!support.supported) continue;
      const notes: string[] = [];
      if (attempt.hardwareAcceleration !== "prefer-hardware") {
        notes.push(
          "Hardware H.264 is not available for this size. A software H.264 encoder is used instead, at the full resolution and frame rate.",
        );
      }
      if (attempt.bitrateMode !== "variable") {
        notes.push("This encoder does not offer variable bitrate here, so a high constant bitrate is used.");
      }
      const hardware = attempt.hardwareAcceleration === "prefer-hardware";
      return {
        ...attempt,
        latencyMode: "quality",
        bitrate: opts.bitrate,
        width: opts.width,
        height: opts.height,
        framerate: opts.fps,
        note: notes.length ? notes.join(" ") : null,
        engineLabel: hardware ? "WebCodecs · hardware H.264" : "WebCodecs · software H.264",
      };
    } catch {
      // The browser rejected the config shape. Try the next candidate.
    }
  }
  return null;
}
