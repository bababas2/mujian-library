import { useEffect, useState } from 'react';

function bufferedAhead(video) {
  for (let i = 0; i < video.buffered.length; i++) {
    const end = video.buffered.end(i);
    if (video.currentTime >= video.buffered.start(i) && video.currentTime < end) {
      return end - video.currentTime;
    }
  }
  return 0;
}

async function toggleFullscreen(shell, onError) {
  try {
    if (!shell?.requestFullscreen) throw new Error('全屏不可用');
    await (document.fullscreenElement
    ? document.exitFullscreen()
    : shell.requestFullscreen());
    onError('');
  } catch {
    onError('无法进入或退出视频全屏。可以使用影院模式，或在 Windows 应用中按 F11。');
  }
}

export default function DesktopPlaybackTools({ videoRef, shellRef, theater, onToggleTheater, hdr, isNetdisk }) {
  const [condition, setCondition] = useState(null);
  const [standardDisplay, setStandardDisplay] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');

  useEffect(() => {
    const dynamicRange = window.matchMedia('(dynamic-range: standard)');
    const highRange = window.matchMedia('(dynamic-range: high)');
    const update = () => setStandardDisplay(dynamicRange.matches && !highRange.matches);
    dynamicRange.addEventListener('change', update);
    highRange.addEventListener('change', update);
    update();
    return () => {
      dynamicRange.removeEventListener('change', update);
      highRange.removeEventListener('change', update);
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const desktop = window.matchMedia('(min-width: 900px) and (pointer: fine)');
    let previous = video.getVideoPlaybackQuality?.();
    let previousTime = video.currentTime;
    let waitingAt = null;
    let droppedWindows = 0;
    let hasPlayed = !video.paused && video.readyState >= 3;

    const onPlaying = () => {
      hasPlayed = true;
      waitingAt = null;
      setCondition((current) => current === 'buffering' ? null : current);
    };
    const onWaiting = () => {
      if (hasPlayed && !video.seeking && !video.paused) waitingAt ??= performance.now();
    };
    function reset() {
      waitingAt = null;
      droppedWindows = 0;
      previous = video.getVideoPlaybackQuality?.();
      previousTime = video.currentTime;
      setCondition(null);
    }

    const timer = window.setInterval(() => {
      const quality = video.getVideoPlaybackQuality?.();
      const frames = quality && previous ? quality.totalVideoFrames - previous.totalVideoFrames : 0;
      const drops = quality && previous ? quality.droppedVideoFrames - previous.droppedVideoFrames : 0;
      const progressed = video.currentTime - previousTime;
      previous = quality;
      previousTime = video.currentTime;
      if (!desktop.matches || document.hidden || video.paused || video.seeking || video.ended) {
        droppedWindows = 0;
        return;
      }
      const ahead = bufferedAhead(video);
      if (waitingAt !== null && performance.now() - waitingAt >= 2000 && ahead < 0.75) {
        droppedWindows = 0;
        setCondition('buffering');
        return;
      }
      if (progressed <= 0 || ahead < 2 || frames < 24) {
        droppedWindows = 0;
        setCondition((current) => current === 'drops' ? null : current);
        return;
      }
      droppedWindows = drops >= 4 && drops / frames >= 0.05 ? droppedWindows + 1 : 0;
      setCondition(droppedWindows >= 2 ? 'drops' : null);
    }, 2200);

    function onKey(event) {
      const target = event.target;
      if (!desktop.matches || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey
        || event.shiftKey || document.querySelector('dialog[open], [aria-modal="true"]')
        || target?.isContentEditable
        || target?.closest?.('input, select, textarea, button, a, summary, video, [role="slider"], [role="button"]')) return;
      if (document.fullscreenElement && document.fullscreenElement !== shellRef.current) return;
      const key = event.key.toLowerCase();
      if (event.repeat && [' ', 'k', 'm', 'f'].includes(key)) return;
      if (key === ' ' || key === 'k') {
        event.preventDefault();
        if (video.paused) video.play().catch(() => {});
        else video.pause();
      } else if ((key === 'arrowleft' || key === 'arrowright') && Number.isFinite(video.duration) && video.duration > 0) {
        event.preventDefault();
        const seconds = video.duration >= 30 * 60 ? 10 : 5;
        video.currentTime = Math.min(video.duration, Math.max(0, video.currentTime + (key === 'arrowleft' ? -seconds : seconds)));
      } else if (key === 'm') {
        video.muted = !video.muted;
      } else if (key === 'f') {
        toggleFullscreen(shellRef.current, setFullscreenError);
      }
    }

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    for (const event of ['seeking', 'pause', 'ended', 'emptied']) video.addEventListener(event, reset);
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', reset);
    return () => {
      clearInterval(timer);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      for (const event of ['seeking', 'pause', 'ended', 'emptied']) video.removeEventListener(event, reset);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [videoRef, shellRef]);

  let advice;
  if (condition === 'buffering') {
    advice = isNetdisk
      ? '视频缓冲快用完了。可以先暂停，让缓冲条积累一些，再继续播放。'
      : '视频正在等待读取数据。可暂停等待缓冲，或选择较低画质。';
  } else if (condition === 'drops') {
    advice = '前方有缓冲，但浏览器持续掉帧。可先检查浏览器硬件加速，或者手动选择较低画质。';
  } else if (hdr && standardDisplay) {
    advice = '这是 HDR 片源，当前浏览器报告标准动态范围。如果画面偏暗，检查系统 HDR 设置，或选择有 SDR 标记的片源。';
  }

  return (
    <div className="desktop-playback-tools">
      <div className="desktop-playback-actions">
        <button type="button" className="button button-ghost button-small" aria-pressed={theater}
          onClick={onToggleTheater}>{theater ? '退出影院模式' : '影院模式'}</button>
        {document.fullscreenEnabled && (
          <button type="button" className="button button-ghost button-small"
            onClick={() => toggleFullscreen(shellRef.current, setFullscreenError)}>全屏</button>
        )}
        <details><summary>快捷键</summary><p>空格 / K 播放暂停 · ← / → 快退快进 · M 静音 · F 全屏</p></details>
      </div>
      {advice && <p className="desktop-playback-advice" role="status">{advice}</p>}
      {fullscreenError && <p className="desktop-playback-advice" role="alert">{fullscreenError}</p>}
    </div>
  );
}
