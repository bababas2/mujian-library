// video.error=4 既可能是编码不兼容，也可能是代理返回了HTTP错误，需先区分。
export async function inspectMediaResponse(src, signal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(abort, 8000);
  let reader;
  try {
    const response = await fetch(src, {
      headers: { Range: 'bytes=0-1023' }, cache: 'no-store', signal: controller.signal,
    });
    reader = response.body?.getReader();
    const first = await reader?.read();
    const head = first?.value?.slice(0, 2048) || new Uint8Array();
    const text = new TextDecoder().decode(head).trimStart();
    if (!response.ok) {
      let error;
      try { error = JSON.parse(text).error; } catch { /* 非JSON网关错误。 */ }
      const upstream = error?.details?.code === 'upstream-status' ? error.details.status : null;
      return {
        media: false,
        reason: upstream ? `网盘源站返回 HTTP ${upstream}` : `视频请求返回 HTTP ${response.status}`,
        refreshFirst: [401, 403, 412].includes(upstream || response.status),
      };
    }
    const type = response.headers.get('content-type') || '';
    const mp4 = String.fromCharCode(...head.slice(4, 8)) === 'ftyp';
    const hls = text.startsWith('#EXTM3U');
    const webm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
    const errorPage = /html|json/i.test(type) || /^(?:<!doctype|<html)/i.test(text);
    return {
      media: !errorPage && (mp4 || hls || webm),
      reason: errorPage ? '视频地址返回了错误页面' : '浏览器无法打开当前视频数据',
      refreshFirst: false,
    };
  } catch {
    return { media: false, reason: '视频请求连接失败或超时', refreshFirst: true };
  } finally {
    reader?.cancel().catch(() => {});
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}
