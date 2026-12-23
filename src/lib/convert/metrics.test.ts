import assert from "node:assert/strict";
import test from "node:test";
import { inspectSource, validateHtml } from "./inspect-source.ts";
import {
  clampDuration,
  computeOutputSize,
  DEFAULT_DURATION,
  DEFAULT_FPS,
  DEFAULT_QUALITY,
  estimateBytes,
  evenUp,
  frameCount,
  MAX_DURATION,
  qualityBitrate,
} from "./metrics.ts";

test("defaults are 30 seconds at 60 fps", () => {
  assert.equal(DEFAULT_DURATION, 30);
  assert.equal(DEFAULT_FPS, 60);
  assert.equal(DEFAULT_QUALITY, "balanced");
  assert.equal(frameCount(30, 60), 1800);
  assert.equal(frameCount(60, 60), 3600);
  assert.equal(frameCount(30, 30), 900);
});

test("balanced preset keeps 30s 1080p 60fps under 25 MB", () => {
  const compact = estimateBytes(qualityBitrate(1920, 1080, 60, "compact"), 30);
  const balanced = estimateBytes(qualityBitrate(1920, 1080, 60, "balanced"), 30);
  const high = estimateBytes(qualityBitrate(1920, 1080, 60, "high"), 30);
  assert.ok(compact < balanced, "compact should be smaller than balanced");
  assert.ok(balanced < 25 * 1024 * 1024, `balanced estimate ${balanced} should be under 25 MiB`);
  assert.ok(balanced < 25_000_000, `balanced estimate ${balanced} should be under 25 MB decimal`);
  assert.ok(high > balanced, "high should be larger than balanced");
});

test("duration cannot exceed 60 seconds", () => {
  assert.equal(MAX_DURATION, 60);
  assert.deepEqual(clampDuration(90), { value: 60, clamped: true });
  assert.deepEqual(clampDuration(0), { value: 1, clamped: true });
  assert.deepEqual(clampDuration(12), { value: 12, clamped: false });
});

test("output size preserves aspect and stays even", () => {
  assert.equal(evenUp(961), 962);
  const original = computeOutputSize({
    srcWidth: 960,
    srcHeight: 540,
    resolution: "original",
    aspect: "original",
    customWidth: 100,
    customHeight: 100,
  });
  assert.equal(original.width, 960);
  assert.equal(original.height, 540);
  assert.equal(original.scaled, false);

  const hd = computeOutputSize({
    srcWidth: 960,
    srcHeight: 540,
    resolution: "720",
    aspect: "original",
    customWidth: 100,
    customHeight: 100,
  });
  assert.equal(hd.width / hd.height, 960 / 540);
  assert.equal(Math.min(hd.width, hd.height), 720);

  const square = computeOutputSize({
    srcWidth: 960,
    srcHeight: 540,
    resolution: "original",
    aspect: "1:1",
    customWidth: 100,
    customHeight: 100,
  });
  assert.equal(square.width, square.height);
  assert.equal(square.letterboxed, true);
  assert.ok(square.drawW <= square.width && square.drawH <= square.height);
});

test("source inspection finds motion without changing duration", () => {
  const html = `<style>html, body { width: 960px; height: 540px; } .a { animation: spin 3s infinite; }</style><canvas width="10" height="10"></canvas><img src="images/a.png">`;
  const info = inspectSource(html);
  assert.equal(info.guessedWidth, 960);
  assert.equal(info.guessedHeight, 540);
  assert.equal(info.infinite, true);
  assert.equal(info.hasCanvas, true);
  assert.deepEqual(info.relativeAssets, ["images/a.png"]);
  assert.equal(validateHtml("", "page.html"), "This HTML file is empty.");
  assert.equal(validateHtml("<p>Hi</p>", "notes.txt"), "Only .html and .htm files can be converted.");
});
