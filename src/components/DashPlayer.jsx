import { useEffect, useRef } from 'react';

const HIGH_WATER_SECONDS = 90;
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
  const size = (buffer[offset] << 24 | buffer[offset + 1] << 16 | buffer[offset + 2] << 8 | buffer[offset + 3]) >>> 0;
  const type = String.fromCharCode(buffer[offset + 4], buffer[offset + 5], buffer[offset + 6], buffer[offset + 7]);
  return { size, type };
}

/** 从文件头逐块拉取，遍历 box 定位 init 段与 sidx 索引。 */
async function loadIndex(url, signal) {
  let buffer = new Uint8Array(0);
  let total = null;
  for (;;) {
    const start = buffer.length;
    const end = start + INDEX_CHUNK_BYTES - 1;
    const response = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal });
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
    let needMore = false;
    while (offset + 8 <= buffer.length) {
      const { size, type } = readBox(buffer, offset);
      if (size < 8) throw new Error('分片索引结构异常');
      if (offset + size > buffer.length) { needMore = true; break; }
      if (type === 'sidx') sidx = parseSidx(buffer, offset);
      if (type === 'moof') break; // 已进入分片区，说明没有 sidx
      offset += size;
    }
    if (sidx) {
      return {
        init: buffer.slice(0, sidx.sidxEnd),
        ...sidx,
      };
    }
    if (needMore && (!total || buffer.length < total)) continue;
    throw new Error('未找到分片索引（sidx）');
  }
}

function fetchRange(url, start, end, signal) {
  return fetch(url, { headers: { Range: `bytes=${start}-${end}` }, signal })
    .then(async (response) => {
      if (response.status !== 200 && response.status !== 206) throw new Error(`分片拉取失败 ${response.status}`);
      if (response.status === 200 && start > 0) throw new Error('视频源不支持分段拉取');
      return new Uint8Array(await response.arrayBuffer());
    });
}

/**
 * B 站 DASH 播放引擎：
 * 音视频各一个 SourceBuffer，按 sidx 索引顺序拉取分片、双缓冲合流；
 * 拖动进度时从目标时间对应的分片重新缓冲，缓冲水位超过 90 秒暂停拉取。
 */
function createDashEngine({ video, videoUrl, audioUrl, videoCodecs, audioCodecs, onFatal }) {
  const mediaSource = new MediaSource();
  const objectUrl = URL.createObjectURL(mediaSource);
  const controller = new AbortController();
  const tracks = {};
  let started = false;

  function bufferedEnd(sourceBuffer) {
    const ranges = sourceBuffer.buffered;
    return ranges.length > 0 ? ranges.end(ranges.length - 1) : 0;
  }

  function createTrack(sourceBuffer, url, index) {
    let cursor = index.sidxEnd + index.firstOffset;
    const segments = index.refs.map((ref) => {
      const segment = { start: cursor, end: cursor + ref.size - 1, duration: ref.duration };
      cursor += ref.size;
      return segment;
    });
    return { sourceBuffer, url, segments, timescale: index.timescale, index: 0, init: index.init, queue: Promise.resolve() };
  }

  function append(track, bytes) {
    track.queue = track.queue.then(() => new Promise((resolve, reject) => {
      const sb = track.sourceBuffer;
      const onUpdate = () => {
        sb.removeEventListener('updateend', onUpdate);
        sb.removeEventListener('error', onError);
        resolve();
      };
      const onError = () => {
        sb.removeEventListener('updateend', onUpdate);
        sb.removeEventListener('error', onError);
        reject(new Error('缓冲失败'));
      };
      sb.addEventListener('updateend', onUpdate);
      sb.addEventListener('error', onError);
      try {
        sb.appendBuffer(bytes);
      } catch {
        onError();
      }
    }));
    return track.queue;
  }

  function pump(track) {
    track.queue = track.queue.then(async () => {
      while (track.index < track.segments.length) {
        if (bufferedEnd(track.sourceBuffer) - video.currentTime > HIGH_WATER_SECONDS && !video.seeking) break;
        const segment = track.segments[track.index];
        const bytes = await fetchRange(track.url, segment.start, segment.end, controller.signal);
        await append(track, bytes);
        track.index += 1;
      }
    }).catch((error) => {
      if (!controller.signal.aborted) onFatal(`分片缓冲中断：${error.message}`);
    });
  }

  function pumpAll() {
    for (const track of [tracks.v, tracks.a]) {
      if (track) pump(track);
    }
  }

  function seekIndex(track, time) {
    const target = time * track.timescale;
    let acc = 0;
    for (let i = 0; i < track.segments.length; i += 1) {
      acc += track.segments[i].duration;
      if (acc > target) return i;
    }
    return Math.max(0, track.segments.length - 1);
  }

  const onSeeking = () => {
    for (const track of [tracks.v, tracks.a]) {
      if (!track) continue;
      track.queue = track.queue.then(async () => {
        try { track.sourceBuffer.abort(); } catch { /* 忽略非追加状态的 abort */ }
        track.index = seekIndex(track, video.currentTime);
      }).catch(() => {});
      pump(track);
    }
  };
  const onTimeUpdate = () => pumpAll();

  mediaSource.addEventListener('sourceopen', () => {
    if (started) return;
    started = true;
    (async () => {
      try {
        const sbV = mediaSource.addSourceBuffer(`video/mp4; codecs="${videoCodecs}"`);
        const sbA = mediaSource.addSourceBuffer(`audio/mp4; codecs="${audioCodecs}"`);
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
        // 看门狗：初始化成功但 15 秒后仍没有任何可播放数据（典型场景：4K 档只有
        // HEVC 编码而浏览器无法解码、或分片请求挂死），触发 fatal 让播放页自动回退，
        // 而不是停在黑屏画面。
        setTimeout(() => {
          if (!controller.signal.aborted && video.readyState < 2 && !video.error) {
            onFatal('DASH 分片长时间未缓冲到可播放数据（该档位编码可能不受支持），正在尝试其他方式');
          }
        }, 15000);
      } catch (error) {
        if (!controller.signal.aborted) onFatal(`DASH 初始化失败：${error.message}`);
      }
    })();
  }, { once: true });

  return {
    attach() {
      video.src = objectUrl;
      video.addEventListener('seeking', onSeeking);
      video.addEventListener('timeupdate', onTimeUpdate);
    },
    detach() {
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('timeupdate', onTimeUpdate);
    },
    abort() {
      controller.abort();
      for (const track of [tracks.v, tracks.a]) {
        if (track) {
          try { track.sourceBuffer.abort(); } catch { /* 忽略 */ }
        }
      }
      URL.revokeObjectURL(objectUrl);
    },
  };
}

/**
 * B 站 DASH 播放器：1080P+/4K 的音视频分离流需要 MediaSource 合流。
 * 对外暴露与普通 <video> 相同的事件接口，videoRef 指向内部 video 元素以便复用进度/倍速逻辑。
 */
export default function DashPlayer({ stream, videoRef, subtitle, onLoadedMetadata, onTimeUpdate, onPause, onEnded, onError }) {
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
    <video ref={videoRef} controls playsInline
      onLoadedMetadata={onLoadedMetadata}
      onTimeUpdate={onTimeUpdate}
      onPause={onPause}
      onEnded={onEnded}
      onError={() => onError?.('视频解码失败：当前清晰度的编码可能不受浏览器支持')}
    >
      {subtitle && <track key={subtitle.id} kind="subtitles" src={`/api/subtitles/${subtitle.id}/vtt`} srcLang={subtitle.language} label={`${subtitle.groupName || '字幕'} ${subtitle.variant === 'traditional' ? '繁体' : ''}`} default />}
      你的浏览器不支持 HTML5 视频播放。
    </video>
  );
}
