import { useEffect, useState } from 'react';
import { formatSeconds } from '../lib/format.js';

export default function PlaybackBuffer({ videoRef, videoKey }) {
  const [playback, setPlayback] = useState({ duration: 0, position: 0, ranges: [], ahead: 0 });

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;

    function update() {
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const position = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const ranges = [];
      let ahead = 0;
      for (let i = 0; i < video.buffered.length; i += 1) {
        const start = video.buffered.start(i);
        const end = video.buffered.end(i);
        if (duration) ranges.push({ start: start / duration * 100, width: (Math.min(end, duration) - start) / duration * 100 });
        if (position >= start && position <= end) ahead = end - position;
      }
      setPlayback({ duration, position, ranges, ahead });
    }

    const events = ['progress', 'timeupdate', 'loadedmetadata', 'durationchange', 'seeking', 'seeked', 'emptied', 'loadeddata'];
    events.forEach((name) => video.addEventListener(name, update));
    // SourceBuffer may evict old ranges without a media progress event.
    const timer = setInterval(update, 1000);
    update();
    return () => {
      clearInterval(timer);
      events.forEach((name) => video.removeEventListener(name, update));
    };
  }, [videoRef, videoKey]);

  const { duration, position, ranges, ahead } = playback;
  const percent = duration ? Math.min(100, position / duration * 100) : 0;
  return (
    <div className="playback-buffer">
      <div className="playback-buffer-seek">
        <div className="playback-buffer-track" aria-hidden="true">
          {ranges.map((range, index) => <span className="playback-buffer-range" key={index}
            style={{ left: `${range.start}%`, width: `${range.width}%` }} />)}
          <span className="playback-buffer-played" style={{ width: `${percent}%` }} />
          <span className="playback-buffer-thumb" style={{ left: `${percent}%` }} />
        </div>
        <input type="range" aria-label="播放进度" min="0" max={duration || 1} step="0.1"
          value={Math.min(position, duration || 0)} disabled={!duration}
          aria-valuetext={`${formatSeconds(position)} / ${duration ? formatSeconds(duration) : '时长待加载'}`}
          onChange={(event) => {
            const video = videoRef.current;
            if (video && duration) video.currentTime = Number(event.target.value);
          }} />
      </div>
      <div className="playback-buffer-meta">
        <span>{formatSeconds(position)} / {duration ? formatSeconds(duration) : '时长待加载'}</span>
        <span className="playback-buffer-status"><i aria-hidden="true" />前方已缓冲 {Math.floor(ahead)} 秒</span>
      </div>
    </div>
  );
}
