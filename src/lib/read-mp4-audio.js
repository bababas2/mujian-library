import { inspectMp4Audio } from './mp4-audio.js';

export function readMp4Audio(src, signal) {
  return inspectMp4Audio(async (start, length) => {
    const response = await fetch(src, {
      headers: { Range: `bytes=${start}-${start + length - 1}` },
      cache: 'no-store',
      signal,
    });
    const reader = response.body?.getReader();
    try {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
      const end = Number(range?.[2]);
      const total = Number(range?.[3]);
      if (!reader || response.status !== 206 || !range || Number(range[1]) !== start
        || !Number.isSafeInteger(total) || end < start || end >= total || end >= start + length) {
        throw new Error('MP4 metadata range unavailable');
      }
      const bytes = new Uint8Array(end - start + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { done, value } = await reader.read();
        if (done || value.length > bytes.length - offset) throw new Error('Invalid MP4 metadata response');
        bytes.set(value, offset);
        offset += value.length;
      }
      return { bytes, total };
    } finally {
      reader?.cancel().catch(() => {});
    }
  });
}
