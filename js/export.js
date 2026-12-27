import { Output, Mp4OutputFormat, BufferTarget, StreamTarget, CanvasSource, canEncodeVideo } from '../vendor/mediabunny.min.mjs';
import { drawFrame, requestTiles } from './render.js';

const BITRATE = 9e6;
export async function pickCodec(width, height) {
  for (const codec of ['avc', 'hevc', 'av1']) {
    if (await canEncodeVideo(codec, { width, height, bitrate: BITRATE }).catch(() => false)) return codec;
  }
  return null;
}
// Renders frame by frame, not in real time. Returns a Blob, or null when written straight to fileHandle.
export async function exportMp4({ film, info, width, height, fps = 30, codec, fileHandle, onProgress, signal }) {
  const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { alpha: false });
  const writable = fileHandle ? await fileHandle.createWritable() : null;
  const target = writable ? new StreamTarget(writable, { chunked: true }) : new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: writable ? false : 'in-memory' }), target });
  const source = new CanvasSource(canvas, { codec, bitrate: BITRATE, keyFrameInterval: 2 });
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
