import { useEffect, useRef } from 'react';
import SubtitleTrack from './SubtitleTrack.jsx';
import { mediaSourceConstructor } from '../lib/media-source.js';

const HIGH_WATER_SECONDS = 30;
const INDEX_CHUNK_BYTES = 262144;

/**
 * 解析 fMP4 的 sidx 索引 box：
 * 记录 timescale、最早解码时间、first_offset 与每个分片的字节大小/时长，
 * 是 MSE 分段缓冲与拖动定位的依据。
 */
function parseSidx(buffer, offset) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const size = view.getUint32(offset);
  const version = view.getUint8(offset + 8);
  let p = offset + 12;
  p += 4; // reference_ID
  const timescale = view.getUint32(p);
  p += 4;
  const readValue = () => {
    if (version === 0) {
      const value = view.getUint32(p);
      p += 4;
      return value;
    }
    const value = (BigInt(view.getUint32(p)) << 32n) | BigInt(view.getUint32(p + 4));
    p += 8;
    return Number(value);
  };
  const earliestPresentationTime = readValue();
  const firstOffset = readValue();
  p += 2; // reserved（ISO 14496-12 规定 16 位）
  const referenceCount = view.getUint16(p);
  p += 2;
  const refs = [];
  for (let i = 0; i < referenceCount; i += 1) {
    const referencedSize = view.getUint32(p) & 0x1fffffff;
    const subsegmentDuration = view.getUint32(p + 4);
    refs.push({ size: referencedSize, duration: subsegmentDuration });
    p += 12;
  }
  return { timescale, earliestPresentationTime, firstOffset, refs, sidxEnd: offset + size };
}

function readBox(buffer, offset) {
  const view = new DataView(buffer.buffer, buffer.byteOffset + offset, Math.max(0, buffer.byteLength - offset));
  let size = view.getUint32(0);
  const type = String.fromCharCode(buffer[offset + 4], buffer[offset + 5], buffer[offset + 6], buffer[offset + 7]);
  let header = 8;
  if (size === 1 && buffer.length >= offset + 16) {
    size = Number(view.getBigUint64(8));
    header = 16;
  } else if (size === 0) {
    size = buffer.length - offset;
  }
  return { size, type, header };
}

async function requestRange(url, start, end, signal) {
  const headers = { Range: `bytes=${start}-${end}` };
  let response;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    response = await fetch(url, { headers, signal, cache: 'no-store' });
    if (![502, 503, 504].includes(response.status) || attempt === 2) return response;
    await response.body?.cancel().catch(() => {});
  }
}

/** 从文件头逐块拉取，遍历 box 定位 moov 初始化段与 sidx 索引。 */
async function loadIndex(url, signal) {
  let buffer = new Uint8Array(0);
  let total = null;
  for (;;) {
    const start = buffer.length;
    const end = start + INDEX_CHUNK_BYTES - 1;
    const response = await requestRange(url, start, end, signal);
    if (response.status !== 200 && response.status !== 206) throw new Error(`索引拉取失败 ${response.status}`);
    if (response.status === 200 && start > 0) throw new Error('视频源不支持分段索引');
    const totalHeader = /\/(\d+)$/.exec(response.headers.get('content-range') || '');
    if (totalHeader) total = Number(totalHeader[1]);
    const chunk = new Uint8Array(await response.arrayBuffer());
    const merged = new Uint8Array(buffer.length + chunk.length);
    merged.set(buffer);
    merged.set(chunk, buffer.length);
    buffer = merged;

    let offset = 0;
    let sidx = null;
    let moovEnd = 0;
    let firstMoof = -1;
    let needMore = false;
    while (offset + 8 <= buffer.length) {
      const box = readBox(buffer, offset);
      if (box.size < box.header) throw new Error('分片索引结构异常');
      if (box.type === 'moof') {
        firstMoof = offset;
        break;
      }
      if (offset + box.size > buffer.length) { needMore = true; break; }
      if (box.type === 'moov') moovEnd = offset + box.size;
      if (box.type === 'sidx') sidx = parseSidx(buffer, offset);
      offset += box.size;
    }
    if (sidx && firstMoof >= 0) {
      return {
        // 初始化解码器只需要 ftyp + moov；sidx/ssix 是索引，不能当媒体段追加。
        init: buffer.slice(0, moovEnd || firstMoof),
        ...sidx,
      };
    }
    if (sidx && !needMore && firstMoof < 0) {
      // 有些文件的 sidx 后没有额外 box，firstMoof 会在下一块开头；继续读取即可。
      needMore = true;
    }
    if (needMore && (!total || buffer.length < total)) continue;
    if (sidx) {
      return { init: buffer.slice(0, sidx.sidxEnd), ...sidx };
    }
    throw new Error('未找到分片索引（sidx）');
  }
}

function fetchRange(url, start, end, signal) {
  return requestRange(url, start, end, signal)
    .then(async (response) => {
      if (response.status !== 200 && response.status !== 206) throw new Error(`分片拉取失败 ${response.status}`);
      if (response.status === 200 && start > 0) throw new Error('视频源不支持分段拉取');
      return new Uint8Array(await response.arrayBuffer());
    });
}

function waitForUpdateEnd(sourceBuffer) {
  if (!sourceBuffer.updating) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      sourceBuffer.removeEventListener('updateend', done);
      resolve();
    };
    sourceBuffer.addEventListener('updateend', done);
  });
}

/**
 * B 站 DASH 播放引擎：
 * 音视频各一个 SourceBuffer，按 sidx 索引顺序拉取分片、双缓冲合流。
 *
 * 关键实现约束：网络下载不能排在 SourceBuffer 的 append 队列里，否则
 * “pump 等待自己 enqueue 的 append、append 又排在 pump 后面”会形成死锁。
 * 这里每个轨道只有 append/abort 串行，下载循环独立运行。
 */
function createDashEngine({ video, videoUrl, audioUrl, videoCodecs, audioCodecs, onFatal }) {
  const MediaSourceType = mediaSourceConstructor();
  if (!MediaSourceType) throw new Error('当前浏览器不支持音视频分片合流，请使用兼容直链或原平台播放');
  const managed = !globalThis.MediaSource && Boolean(globalThis.ManagedMediaSource);
  const originalRemotePlayback = video.disableRemotePlayback;
  // iOS ManagedMediaSource 在禁用远程播放后才能附加到 video。
  if (managed) video.disableRemotePlayback = true;
  const mediaSource = new MediaSourceType();
  const objectUrl = URL.createObjectURL(mediaSource);
  const controller = new AbortController();
  const tracks = {};
  let started = false;
  let fatalSent = false;
  let startupTimer;

  function fatal(message) {
    if (fatalSent || controller.signal.aborted) return;
    fatalSent = true;
    onFatal?.(message);
  }

  function bufferedAhead(sourceBuffer, time) {
    const ranges = sourceBuffer.buffered;
    for (let i = 0; i < ranges.length; i += 1) {
      if (ranges.start(i) <= time && time < ranges.end(i)) return ranges.end(i) - time;
    }
    return 0;
  }

  function createTrack(sourceBuffer, url, index) {
    // firstOffset 是 sidx 结束后到第一个被索引分片之间的字节数（通常为 0）。
    let cursor = index.sidxEnd + Math.max(0, Number(index.firstOffset) || 0);
    const segments = index.refs.map((ref) => {
      const segment = { start: cursor, end: cursor + ref.size - 1, duration: ref.duration };
      cursor += ref.size;
      return segment;
    });
    return {
      sourceBuffer, url, segments, timescale: index.timescale,
      index: 0, seekVersion: 0, init: index.init, queue: Promise.resolve(), pumping: false, needsPump: false,
    };
  }

  function serialize(track, operation) {
    const run = track.queue.then(operation, operation);
    // 队列本身始终 resolve，避免一次失败阻断后续 abort/清理。
    track.queue = run.catch(() => {});
    return run;
  }

  function append(track, bytes) {
    return serialize(track, () => new Promise((resolve, reject) => {
      const sb = track.sourceBuffer;
      const onUpdate = () => {
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        reject(new Error('SourceBuffer 追加失败（编码可能不受支持）'));
      };
      const cleanup = () => {
        sb.removeEventListener('updateend', onUpdate);
        sb.removeEventListener('error', onError);
      };
      sb.addEventListener('updateend', onUpdate);
      sb.addEventListener('error', onError);
      try {
        sb.appendBuffer(bytes);
      } catch (error) {
        cleanup();
        reject(error);
      }
    }));
  }

  function pumpTrack(track) {
    if (!track) return;
    if (managed && mediaSource.streaming === false) return;
    if (track.pumping) {
      track.needsPump = true;
      return;
    }
    track.pumping = true;
    (async () => {
      do {
        track.needsPump = false;
        while (!controller.signal.aborted && track.index < track.segments.length) {
          if (managed && mediaSource.streaming === false) break;
          if (bufferedAhead(track.sourceBuffer, video.currentTime) > HIGH_WATER_SECONDS) break;
          const seekVersion = track.seekVersion;
          const segment = track.segments[track.index];
          track.index += 1;
          const bytes = await fetchRange(track.url, segment.start, segment.end, controller.signal);
          if (controller.signal.aborted) return;
          if (seekVersion !== track.seekVersion) continue;
          await append(track, bytes);
        }
      } while (track.needsPump && !controller.signal.aborted);
    })().catch((error) => {
      if (error?.name !== 'AbortError') fatal(`分片缓冲中断：${error.message}`);
    }).finally(() => {
      track.pumping = false;
      if (track.needsPump && !controller.signal.aborted) pumpTrack(track);
    });
  }

  function pumpAll() {
    pumpTrack(tracks.v);
    pumpTrack(tracks.a);
  }

  function seekIndex(track, time) {
    const target = Math.max(0, time) * track.timescale;
    let acc = 0;
    for (let i = 0; i < track.segments.length; i += 1) {
      acc += track.segments[i].duration;
      if (acc > target) return i;
    }
    return Math.max(0, track.segments.length - 1);
  }

  function onSeeking() {
    for (const track of [tracks.v, tracks.a]) {
      if (!track) continue;
      track.seekVersion += 1;
      track.index = seekIndex(track, video.currentTime);
      serialize(track, async () => {
        await waitForUpdateEnd(track.sourceBuffer);
        try { track.sourceBuffer.abort(); } catch { /* 忽略非追加状态的 abort */ }
      }).catch(() => {});
      // MSE 需要先缓冲跳转位置的数据，浏览器随后才会触发 seeked。
      pumpTrack(track);
    }
  }
  const onSeeked = () => pumpAll();
  const onTimeUpdate = () => pumpAll();
  const onWaiting = () => pumpAll();
  const onPlaying = () => pumpAll();
  function watchStartup() {
    clearTimeout(startupTimer);
    if (managed && mediaSource.streaming === false) return;
    startupTimer = setTimeout(() => {
      if (!controller.signal.aborted && video.readyState < 2 && !video.error
        && !(managed && mediaSource.streaming === false)) {
        fatal('DASH 分片长时间未缓冲到可播放数据');
      }
    }, 15000);
  }
  const onStartStreaming = () => {
    pumpAll();
    if (tracks.v && tracks.a) watchStartup();
  };
  if (managed) mediaSource.addEventListener('startstreaming', onStartStreaming);

  mediaSource.addEventListener('sourceopen', () => {
    if (started) return;
    started = true;
    (async () => {
      try {
        const videoType = `video/mp4; codecs="${videoCodecs}"`;
        const audioType = `audio/mp4; codecs="${audioCodecs}"`;
        if (videoCodecs && !MediaSourceType.isTypeSupported(videoType)) {
          throw new Error(`浏览器不支持视频编码 ${videoCodecs}`);
        }
        if (audioCodecs && !MediaSourceType.isTypeSupported(audioType)) {
          throw new Error(`浏览器不支持音频编码 ${audioCodecs}`);
        }
        const sbV = mediaSource.addSourceBuffer(videoType);
        const sbA = mediaSource.addSourceBuffer(audioType);
        const [vIndex, aIndex] = await Promise.all([
          loadIndex(videoUrl, controller.signal),
          loadIndex(audioUrl, controller.signal),
        ]);
        tracks.v = createTrack(sbV, videoUrl, vIndex);
        tracks.a = createTrack(sbA, audioUrl, aIndex);
        const durationOf = (index) => (index.earliestPresentationTime + index.refs.reduce((sum, ref) => sum + ref.duration, 0)) / index.timescale;
        try {
          mediaSource.duration = Math.max(durationOf(vIndex), durationOf(aIndex));
        } catch { /* 个别浏览器不允许此刻设置 duration */ }
        await append(tracks.v, tracks.v.init);
        await append(tracks.a, tracks.a.init);
        pumpAll();
        // 看门狗：初始化成功但 15 秒后仍没有可播放数据时触发回退，避免无声黑屏。
        watchStartup();
      } catch (error) {
        if (error?.name !== 'AbortError') fatal(`DASH 初始化失败：${error.message}`);
      }
    })();
  }, { once: true });

  return {
    attach() {
      video.src = objectUrl;
      video.addEventListener('seeking', onSeeking);
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('timeupdate', onTimeUpdate);
      video.addEventListener('waiting', onWaiting);
      video.addEventListener('playing', onPlaying);
    },
    detach() {
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
    },
    abort() {
      controller.abort();
      clearTimeout(startupTimer);
      for (const track of [tracks.v, tracks.a]) {
        if (track) {
          try { track.sourceBuffer.abort(); } catch { /* 忽略 */ }
        }
      }
      URL.revokeObjectURL(objectUrl);
      if (managed) {
        mediaSource.removeEventListener('startstreaming', onStartStreaming);
        video.disableRemotePlayback = originalRemotePlayback;
      }
    },
  };
}

/**
 * B 站 DASH 播放器：1080P+/4K 的音视频分离流需要 MediaSource 合流。
 * 对外暴露与普通 <video> 相同的事件接口，videoRef 指向内部 video 元素以便复用进度/倍速逻辑。
 */
export default function DashPlayer({ stream, videoRef, subtitle, controlsList, onLoadedMetadata, onTimeUpdate, onPause, onEnded, onError }) {
  const engineRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream?.videoUrl || !stream?.audioUrl) return undefined;
    let cancelled = false;
    let engine = null;
    try {
      engine = createDashEngine({
        video,
        videoUrl: stream.videoUrl,
        audioUrl: stream.audioUrl,
        videoCodecs: stream.videoCodecs,
        audioCodecs: stream.audioCodecs,
        onFatal: (message) => {
          if (!cancelled) {
            // eslint-disable-next-line no-console
            console.error('[dash-player] fatal:', message);
            onError?.(message);
          }
        },
      });
      engineRef.current = engine;
      engine.attach();
      video.load();
    } catch (error) {
      if (!cancelled) onError?.(`DASH 播放器启动失败：${error.message}`);
    }
    return () => {
      cancelled = true;
      engine?.detach();
      engine?.abort();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream?.videoUrl, stream?.audioUrl]);

  return (
    <video ref={videoRef} controls controlsList={controlsList} playsInline
      onLoadedMetadata={onLoadedMetadata}
      onTimeUpdate={onTimeUpdate}
      onPause={onPause}
      onEnded={onEnded}
      onError={() => onError?.('视频解码失败：当前清晰度的编码可能不受浏览器支持')}
    >
      <SubtitleTrack subtitle={subtitle} />
      你的浏览器不支持 HTML5 视频播放。
    </video>
  );
}
