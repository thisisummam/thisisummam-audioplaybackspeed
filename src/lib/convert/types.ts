export type Fps = 30 | 60;
export type ResolutionId = "original" | "720" | "1080";
export type QualityId = "compact" | "balanced" | "high";
export type AspectId =
  | "original"
  | "16:9"
  | "9:16"
  | "1:1"
  | "4:5"
  | "3:4"
  | "4:3"
  | "custom";

export type StageId =
  | "idle"
  | "analyzing"
  | "resources"
  | "preparing"
  | "capturing"
  | "encoding"
  | "finalizing"
  | "completed"
  | "cancelled"
  | "error";

export type HtmlAnalysis = {
  width: number;
  height: number;
  background: string;
  aspect: string;
  cssAnimations: number;
  infinite: boolean;
  transitions: number;
  waapi: number;
  usesRaf: boolean;
  canvases: number;
  finiteDurationsMs: number[];
  limitations: string[];
  warnings: string[];
};

export type ProgressUpdate = {
  stage: StageId;
  frame: number;
  encoded: number;
  total: number;
  elapsedMs: number;
  engine: string;
  detail: string;
};

export type ConvertResult = {
  blob: Blob;
  width: number;
  height: number;
  frames: number;
  fps: Fps;
  duration: number;
  engine: string;
  note: string | null;
};

export class ConvertError extends Error {
  readonly code: string;

  constructor(message: string, code = "error") {
    super(message);
    this.name = "ConvertError";
    this.code = code;
  }
}

export class CancelledError extends ConvertError {
  constructor() {
    super("Conversion cancelled.", "cancelled");
    this.name = "CancelledError";
  }
}
