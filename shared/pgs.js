// Presentation Graphic Stream (Blu-ray SUP). Keep compressed bitmaps until their cue is displayed.
export function parsePgs(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const palettes = new Map();
  const objects = new Map();
  const pending = new Map();
  const frames = [];
  let composition = null;
  let offset = 0;
  const invalid = () => new Error('无效或不完整的 PGS/SUP 字幕');

  while (offset + 13 <= bytes.length) {
    if (view.getUint16(offset) !== 0x5047) throw invalid();
    const time = view.getUint32(offset + 2) / 90000;
    const type = bytes[offset + 10];
    const size = view.getUint16(offset + 11);
    const start = offset + 13;
    const end = start + size;
    if (end > bytes.length) throw invalid();
    offset = end;

    if (type === 0x16) {
      if (size < 11) throw invalid();
      const width = view.getUint16(start);
      const height = view.getUint16(start + 2);
      if (!width || !height || width > 4096 || height > 4096 || width * height > 9000000) throw invalid();
      if (bytes[start + 7] & 0x80) {
        palettes.clear();
        objects.clear();
        pending.clear();
      }
      const placements = [];
      let pos = start + 11;
      for (let i = 0; i < bytes[start + 10]; i += 1) {
        if (pos + 8 > end || i >= 16) throw invalid();
        const placement = { id: view.getUint16(pos), x: view.getUint16(pos + 4), y: view.getUint16(pos + 6) };
        const cropped = bytes[pos + 3] & 0x80;
        pos += 8;
        if (cropped) {
          if (pos + 8 > end) throw invalid();
          placement.crop = [0, 2, 4, 6].map((delta) => view.getUint16(pos + delta));
          pos += 8;
        }
        placements.push(placement);
      }
      composition = { time, width, height, paletteId: bytes[start + 9], placements };
    } else if (type === 0x14) {
      if (size < 2 || (size - 2) % 5) throw invalid();
      const id = bytes[start];
      const palette = new Uint8ClampedArray(palettes.get(id) || 1024);
      for (let pos = start + 2; pos + 4 < end; pos += 5) {
        const index = bytes[pos] * 4;
        const y = (bytes[pos + 1] - 16) * 1.164;
        const cr = bytes[pos + 2] - 128;
        const cb = bytes[pos + 3] - 128;
        palette[index] = y + 1.793 * cr;
        palette[index + 1] = y - .534 * cr - .213 * cb;
        palette[index + 2] = y + 2.112 * cb;
        palette[index + 3] = bytes[pos + 4];
      }
      palettes.set(id, palette);
    } else if (type === 0x15) {
      if (size < 4) throw invalid();
      const id = view.getUint16(start);
      const first = Boolean(bytes[start + 3] & 0x80);
      if (first) {
        if (size < 11) throw invalid();
        const width = view.getUint16(start + 7);
        const height = view.getUint16(start + 9);
        if (!width || !height || width > 4096 || height > 4096 || width * height > 9000000) throw invalid();
        pending.set(id, { width, height, chunks: [] });
      }
      const object = pending.get(id);
      if (object) {
        object.chunks.push(bytes.subarray(start + (first ? 11 : 4), end));
        if (bytes[start + 3] & 0x40) {
          objects.set(id, object);
          pending.delete(id);
        }
      }
    } else if (type === 0x80 && composition) {
      const { placements, paletteId, ...frame } = composition;
      frame.palette = palettes.get(paletteId);
      frame.objects = placements.flatMap((placement) => {
        const bitmap = objects.get(placement.id);
        return bitmap ? [{ ...placement, ...bitmap }] : [];
      });
      if (frames.length >= 25000) throw invalid();
      frames.push(frame);
      composition = null;
    }
  }
  if (offset !== bytes.length || !frames.some((frame) => frame.palette && frame.objects.length)) throw invalid();
  return frames.sort((a, b) => a.time - b.time);
}

export function pgsFrameAt(frames, time) {
  let low = 0;
  let high = frames.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (frames[mid].time <= time) low = mid + 1;
    else high = mid;
  }
  return frames[low - 1] || null;
}

export function decodePgsBitmap(bitmap, palette, pixels) {
  let chunkIndex = 0;
  let offset = 0;
  let x = 0;
  let y = 0;
  function read() {
    while (chunkIndex < bitmap.chunks.length && offset >= bitmap.chunks[chunkIndex].length) {
      chunkIndex += 1;
      offset = 0;
    }
    return bitmap.chunks[chunkIndex]?.[offset++] ?? -1;
  }

  while (y < bitmap.height) {
    let color = read();
    if (color < 0) break;
    let run = 1;
    if (color === 0) {
      const flags = read();
      if (flags < 0) break;
      if (flags === 0) {
        x = 0;
        y += 1;
        continue;
      }
      run = flags & 0x3f;
      if (flags & 0x40) {
        const next = read();
        if (next < 0) break;
        run = (run << 8) | next;
      }
      if (flags & 0x80) color = read();
      if (color < 0) break;
    }
    const pixelEnd = Math.min(x + run, bitmap.width);
    const rgba = palette.subarray(color * 4, color * 4 + 4);
    for (; x < pixelEnd; x += 1) pixels.set(rgba, (y * bitmap.width + x) * 4);
  }
}
