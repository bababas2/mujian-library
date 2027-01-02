import { useEffect, useRef, useState } from 'react';
import { decodePgsBitmap, parsePgs, pgsFrameAt } from '../../shared/pgs.js';

export default function PgsSubtitle({ subtitleId, videoRef, videoKey, size = 1 }) {
  const canvasRef = useRef(null);
  const sizeRef = useRef(size);
  const renderRef = useRef(null);
  const [error, setError] = useState('');

  useEffect(() => {
    sizeRef.current = size;
    renderRef.current?.();
  }, [size]);

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return undefined;

    const abort = new AbortController();
    const context = canvas.getContext('2d');
    const bitmap = document.createElement('canvas');
    const bitmapContext = bitmap.getContext('2d');
    let frames = [];
    let previousFrame = null;
    let previousSize = null;
    let animation = 0;
    setError('');

    function render() {
      const frame = pgsFrameAt(frames, video.currentTime);
      canvas.hidden = !frame?.objects.length || !frame.palette;
      if (canvas.hidden) return;

      const videoWidth = video.videoWidth || frame.width;
      const videoHeight = video.videoHeight || frame.height;
      const scale = Math.min(video.clientWidth / videoWidth, video.clientHeight / videoHeight);
      canvas.style.width = `${videoWidth * scale}px`;
      canvas.style.height = `${videoHeight * scale}px`;
      const requestedSize = sizeRef.current;
      if (frame === previousFrame && requestedSize === previousSize) return;

      previousFrame = frame;
      previousSize = requestedSize;
      canvas.width = frame.width;
      canvas.height = frame.height;

      // Resize the subtitle group around its bottom center and keep it inside
      // the video frame. The bitmap itself keeps the original aspect ratio.
      let left = 0, top = 0, factor = 1, destinationX = 0, destinationY = 0;
      if (requestedSize !== 1) {
        left = Math.min(...frame.objects.map((object) => object.x));
        top = Math.min(...frame.objects.map((object) => object.y));
        const right = Math.max(...frame.objects.map((object) => object.x + (object.crop?.[2] ?? object.width)));
        const bottom = Math.max(...frame.objects.map((object) => object.y + (object.crop?.[3] ?? object.height)));
        const width = right - left;
        const height = bottom - top;
        factor = Math.min(requestedSize, frame.width / Math.max(1, width), frame.height / Math.max(1, height));
        destinationX = Math.max(0, Math.min(frame.width - width * factor, left + width * (1 - factor) / 2));
        destinationY = Math.max(0, Math.min(frame.height - height * factor, bottom - height * factor));
      }
      for (const object of frame.objects) {
        bitmap.width = object.width;
        bitmap.height = object.height;
        const image = bitmapContext.createImageData(object.width, object.height);
        decodePgsBitmap(object, frame.palette, image.data);
        bitmapContext.putImageData(image, 0, 0);
        const [x, y, width, height] = object.crop || [0, 0, object.width, object.height];
        if (width && height) {
          context.drawImage(bitmap, x, y, width, height,
            destinationX + (object.x - left) * factor, destinationY + (object.y - top) * factor,
            width * factor, height * factor);
        }
      }
    }
    renderRef.current = render;

    function tick() {
      render();
      animation = video.paused || video.ended ? 0 : requestAnimationFrame(tick);
    }

    function onPlay() {
      if (!animation) animation = requestAnimationFrame(tick);
    }

    const resize = new ResizeObserver(render);
    resize.observe(video);
    video.addEventListener('play', onPlay);
    video.addEventListener('timeupdate', render);
    video.addEventListener('seeked', render);
    video.addEventListener('loadedmetadata', render);

    fetch(`/api/subtitles/${subtitleId}/download`, { signal: abort.signal })
      .then((response) => {
        if (!response.ok) throw new Error('SUP 字幕文件无法读取');
        return response.arrayBuffer();
      })
      .then((data) => {
        if (abort.signal.aborted) return;
        frames = parsePgs(new Uint8Array(data));
        render();
        if (!video.paused) onPlay();
      })
      .catch((err) => { if (!abort.signal.aborted) setError(err.message || 'SUP 字幕加载失败'); });

    return () => {
      abort.abort();
      resize.disconnect();
      cancelAnimationFrame(animation);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('timeupdate', render);
      video.removeEventListener('seeked', render);
      video.removeEventListener('loadedmetadata', render);
      renderRef.current = null;
      canvas.hidden = true;
    };
  }, [subtitleId, videoRef, videoKey]);

  return (
    <>
      <canvas ref={canvasRef} className="pgs-subtitle" aria-hidden="true" hidden />
      {error && <p className="video-recovery-note" role="status">{error}</p>}
    </>
  );
}
