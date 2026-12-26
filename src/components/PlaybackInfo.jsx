import { useEffect, useState } from 'react';
import { readMp4Audio } from '../lib/read-mp4-audio.js';

const CODEC_NAMES = {
  avc1: 'H.264', avc3: 'H.264', hev1: 'HEVC', hvc1: 'HEVC',
  dvhe: 'HEVC', dvh1: 'HEVC', dva1: 'H.264', dvav: 'H.264',
  av01: 'AV1', vp09: 'VP9', mp4a: 'MPEG-4 Audio',
  'ac-3': 'Dolby Digital', 'ec-3': 'Dolby Digital Plus',
};
const PLAYLIST_RANGE = { SDR: 'SDR', PQ: 'HDR（PQ）', HLG: 'HDR（HLG）' };

function codecName(codec) {
  return CODEC_NAMES[codec?.split('.')[0]] || codec || '未知';
}

export default function PlaybackInfo({ videoRef, stream, hls, isNetdisk }) {
  const [size, setSize] = useState(null);
  const [tracks, setTracks] = useState([]);
  const [selected, setSelected] = useState(-1);
  const [level, setLevel] = useState(null);
  const [inspectAudio, setInspectAudio] = useState(false);
  const [fileAudio, setFileAudio] = useState(null);
  const canInspectAudio = isNetdisk && !stream?.hls && stream?.currentKey !== 'download'
    && stream?.src?.startsWith('/api/proxy/stream?');
  const videoLoaded = Boolean(size);

  useEffect(() => {
    if (!inspectAudio || !canInspectAudio || !videoLoaded) return undefined;
    const controller = new AbortController();
    let cancelled = false;
    const timeout = setTimeout(() => controller.abort(), 12000);
    readMp4Audio(stream.src, controller.signal)
      .then((audio) => { if (!cancelled) setFileAudio(audio); })
      .catch(() => { if (!cancelled) setFileAudio([]); })
      .finally(() => clearTimeout(timeout));
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [inspectAudio, canInspectAudio, videoLoaded, stream?.src]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const native = video.audioTracks;
    const sync = () => {
      setSize(video.videoWidth ? [video.videoWidth, video.videoHeight] : null);
      if (hls) {
        setLevel(hls.levels[hls.currentLevel] || null);
        setTracks(hls.audioTracks.map(({ name, lang, channels, audioCodec }) => ({
          name, lang, channels, codec: audioCodec,
        })));
        setSelected(hls.audioTrack);
      } else {
        setLevel(null);
        const list = Array.from(native || []);
        setTracks(list.map(({ label, language }) => ({ name: label, lang: language })));
        setSelected(list.findIndex((track) => track.enabled));
      }
    };
    const videoEvents = ['loadedmetadata', 'resize', 'emptied'];
    const trackEvents = ['change', 'addtrack', 'removetrack'];
    const hlsEvents = ['hlsAudioTracksUpdated', 'hlsAudioTrackSwitched', 'hlsLevelSwitched'];
    for (const event of videoEvents) video.addEventListener(event, sync);
    for (const event of trackEvents) native?.addEventListener(event, sync);
    for (const event of hlsEvents) hls?.on(event, sync);
    sync();
    return () => {
      for (const event of videoEvents) video.removeEventListener(event, sync);
      for (const event of trackEvents) native?.removeEventListener(event, sync);
      for (const event of hlsEvents) hls?.off(event, sync);
    };
  }, [videoRef, hls]);

  function selectTrack(event) {
    const index = Number(event.target.value);
    if (!tracks[index]) return;
    if (hls) {
      hls.audioTrack = index;
    } else {
      const native = videoRef.current?.audioTracks;
      Array.from(native || []).forEach((track, i) => { track.enabled = i === index; });
    }
    setSelected(index);
  }

  const info = stream?.mediaInfo;
  const active = tracks[selected];
  const fileCodec = fileAudio?.map((track) => codecName(track.codec)).join(' / ');
  const fileChannels = fileAudio?.map(({ channels }) => {
    if (channels === 1) return '1 声道（单声道）';
    if (channels === 2) return '2 声道（立体声）';
    return channels ? `${channels} 声道` : '未知';
  }).join(' / ');
  const loadingAudio = canInspectAudio && inspectAudio && videoLoaded && fileAudio === null;
  return (
    <details className="playback-info" onToggle={(event) => { if (event.currentTarget.open) setInspectAudio(true); }}>
      <summary>播放信息{size ? ` · ${size.join(' × ')}` : ''}</summary>
      <dl>
        <div><dt>实际分辨率</dt><dd>{size?.join(' × ') || '等待视频加载'}</dd></div>
        <div><dt>视频编码</dt><dd>{codecName(info?.videoCodec || stream?.videoCodecs || level?.videoCodec)}</dd></div>
        <div><dt>片源动态范围</dt><dd>{info?.dynamicRange || PLAYLIST_RANGE[level?.attrs?.['VIDEO-RANGE']] || (stream?.hdr ? 'HDR' : '未知')}</dd></div>
        <div><dt>音频编码</dt><dd>{fileCodec || codecName(active?.codec || info?.audioCodec || stream?.audioCodecs || level?.audioCodec)}</dd></div>
        <div><dt>片源声道</dt><dd>{active?.channels || fileChannels || (loadingAudio ? '正在读取…' : '未知')}</dd></div>
      </dl>
      {tracks.length > 1 && (
        <label className="playback-audio-track">
          <span>音轨</span>
          <select value={selected} onChange={selectTrack}>
            {selected < 0 && <option value={-1} disabled>自动</option>}
            {tracks.map((track, index) => (
              <option key={index} value={index}>{track.name || track.lang || `音轨 ${index + 1}`}</option>
            ))}
          </select>
        </label>
      )}
    </details>
  );
}
