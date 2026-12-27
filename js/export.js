import { Output, Mp4OutputFormat, BufferTarget, StreamTarget, CanvasSource, canEncodeVideo } from '../vendor/mediabunny.min.mjs';
import { drawFrame, requestTiles } from './render.js';

// Bits per second for a 1920 x 1080 frame; other frame sizes scale by area
export const QUALITY = {
  best: { scale: 1, rate: 9e6 },
  medium: { scale: 1, rate: 4e6 },
  small: { scale: 2 / 3, rate: 4e6 },
};
export function plan([w, h], quality) {
  const { scale, rate } = QUALITY[quality], width = w * scale, height = h * scale;
  return { width, height, bitrate: Math.round(rate * width * height / (1920 * 1080)) };
}
export async function pickCodec({ width, height, bitrate }) {
  for (const codec of ['avc', 'hevc', 'av1']) {
    if (await canEncodeVideo(codec, { width, height, bitrate }).catch(() => false)) return codec;
  }
  return null;
}
// Renders frame by frame, not in real time. Returns a Blob, or null when written straight to fileHandle.
export async function exportMp4({ film, info, width, height, bitrate, fps = 30, codec, fileHandle, onProgress, signal }) {
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { alpha: false });
  const writable = fileHandle ? await fileHandle.createWritable() : null;
  const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' }), target });
  const source = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2 });
  output.addVideoTrack(source, { frameRate: fps });
  try {
    await output.start();
    const frames = Math.ceil(film.duration * fps);
    for (let i = 0; i < frames; i++) {
      signal?.throwIfAborted();
      if (i % 6 === 0) for (let k = 60; k >= 6; k -= 6) if (i + k < frames) requestTiles(film, (i + k) / fps, width, height);
      await requestTiles(film, i / fps, width, height);
      drawFrame(ctx, width, height, film, i / fps, info);
      await source.add(i / fps, 1 / fps);
      if (i % 10 === 0) { onProgress(i / frames); await new Promise(r => { const m = new MessageChannel(); m.port1.onmessage = r; m.port2.postMessage(0); }); }
    }
    await output.finalize();
    onProgress(1);
    return writable ? null : new Blob([target.buffer], { type: 'video/mp4' });
  } catch (e) { await output.cancel().catch(() => {}); throw e; }
}
