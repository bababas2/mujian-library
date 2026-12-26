const WINDOW = 4096;
const MAX_REQUESTS = 10;

function typeAt(view, offset) {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));
}

function aacConfiguration(view, start, end) {
  // ESDS descriptors nest ES -> decoder config -> AudioSpecificConfig.
  function find(offset, limit, wanted) {
    while (offset + 2 <= limit) {
      const tag = view.getUint8(offset++);
      let length = 0;
      for (let i = 0; ; i++) {
        if (offset >= limit || i === 4) return null;
        const byte = view.getUint8(offset++);
        length = length * 128 + (byte & 127);
        if (!(byte & 128)) break;
      }
      if (length > limit - offset) return null;
      if (tag === wanted) return [offset, offset + length];
      offset += length;
    }
    return null;
  }

  const es = find(start + 4, end, 3);
  if (!es || es[1] - es[0] < 3) return null;
  const flags = view.getUint8(es[0] + 2);
  let cursor = es[0] + 3 + (flags & 128 ? 2 : 0);
  if (flags & 64) {
    if (cursor >= es[1]) return null;
    cursor += 1 + view.getUint8(cursor);
  }
  if (flags & 32) cursor += 2;
  const decoder = find(cursor, es[1], 4);
  if (!decoder || decoder[1] - decoder[0] < 13 || ![0x40, 0x66, 0x67, 0x68].includes(view.getUint8(decoder[0]))) return null;
  const config = find(decoder[0] + 13, decoder[1], 5);
  if (!config || config[1] - config[0] < 2) return { codec: 'AAC' };
  let bit = config[0] * 8;
  function read(count) {
    if (bit + count > config[1] * 8) return null;
    let value = 0;
    for (let i = 0; i < count; i++, bit++) value = value * 2 + ((view.getUint8(bit >> 3) >> (7 - bit % 8)) & 1);
    return value;
  }
  let objectType = read(5);
  if (objectType === 31) objectType = 32 + read(6);
  if (read(4) === 15) read(24);
  const configuration = read(4);
  // Configuration 0 uses an in-band program layout. PS can expand mono to stereo.
  const channels = objectType === 29 ? undefined : [undefined, 1, 2, 3, 4, 5, 6, 8][configuration];
  return { codec: 'AAC', channels };
}

// Walk only box headers and audio sample descriptions. Video sample tables can
// be megabytes long; their declared sizes let us skip directly to the audio track.
export async function inspectMp4Audio(readRange) {
  let requests = 0;
  let window;
  let offset = 0;
  let total = Number.MAX_SAFE_INTEGER;

  async function bytes(start, length) {
    if (start + length > total) return null;
    if (!window || start < offset || start + length > offset + window.byteLength) {
      if (++requests > MAX_REQUESTS) throw new Error('MP4 metadata request limit');
      const result = await readRange(start, Math.min(WINDOW, total - start));
      window = result.bytes;
      offset = start;
      total = result.total;
    }
    if (start + length > offset + window.byteLength) return null;
    return new DataView(window.buffer, window.byteOffset + start - offset, length);
  }

  async function* boxes(start, end) {
    for (let position = start; position + 8 <= Math.min(end, total);) {
      const head = await bytes(position, 8);
      if (!head) return;
      let size = head.getUint32(0);
      let headerSize = 8;
      if (size === 1) {
        const large = await bytes(position + 8, 8);
        if (!large) return;
        size = Number(large.getBigUint64(0));
        headerSize = 16;
      } else if (size === 0) {
        size = Math.min(end, total) - position;
      }
      const next = position + size;
      if (!Number.isSafeInteger(next) || size < headerSize || next > Math.min(end, total)) return;
      yield { type: typeAt(head, 4), start: position + headerSize, end: next };
      position = next;
    }
  }

  async function child(parent, type) {
    for await (const box of boxes(parent.start, parent.end)) {
      if (box.type === type) return box;
    }
    return null;
  }

  const movie = await child({ start: 0, end: total }, 'moov');
  const tracks = [];
  if (!movie) return tracks;
  for await (const track of boxes(movie.start, movie.end)) {
    if (track.type !== 'trak') continue;
    const media = await child(track, 'mdia');
    if (!media) continue;
    const handler = await child(media, 'hdlr');
    const handlerType = handler && handler.start + 12 <= handler.end && await bytes(handler.start + 8, 4);
    if (!handlerType || typeAt(handlerType, 0) !== 'soun') continue;
    const mediaInfo = await child(media, 'minf');
    const samples = mediaInfo && await child(mediaInfo, 'stbl');
    const description = samples && await child(samples, 'stsd');
    if (!description) continue;

    for await (const entry of boxes(description.start + 8, description.end)) {
      const info = { codec: entry.type };
      const version = entry.start + 28 <= entry.end && await bytes(entry.start + 8, 2);
      if (version && version.getUint16(0) === 0) {
        const children = { start: entry.start + 28, end: entry.end };
        if (entry.type === 'mp4a') {
          const config = await child(children, 'esds');
          const length = config && config.end - config.start;
          const data = length >= 4 && length <= WINDOW && await bytes(config.start, length);
          if (data) Object.assign(info, aacConfiguration(data, 0, data.byteLength));
        } else if (entry.type === 'Opus') {
          const config = await child(children, 'dOps');
          const data = config && config.start + 2 <= config.end && await bytes(config.start, 2);
          if (data) info.channels = data.getUint8(1) || undefined;
        }
      }
      tracks.push(info);
      break;
    }
  }
  return tracks;
}
