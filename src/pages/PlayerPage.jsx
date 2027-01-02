import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Captions, CheckCircle2, CirclePlay, Download, ExternalLink,
  Link2, Pause, Unlink2,
} from 'lucide-react';
import { api, downloadFile } from '../lib/api.js';
import { mediaTypeSupported } from '../lib/media-source.js';
import { inspectMediaResponse } from '../lib/media-diagnostics.js';
import { useToast } from '../context/ToastContext.jsx';
import Spinner from '../components/Spinner.jsx';
import EmptyState from '../components/EmptyState.jsx';
import DashPlayer from '../components/DashPlayer.jsx';
import QuarkSubtitleDialog from '../components/QuarkSubtitleDialog.jsx';
import SubtitleTrack from '../components/SubtitleTrack.jsx';
import PlaybackBuffer from '../components/PlaybackBuffer.jsx';
import PlaybackInfo from '../components/PlaybackInfo.jsx';
import DesktopPlaybackTools from '../components/DesktopPlaybackTools.jsx';
import PgsSubtitle from '../components/PgsSubtitle.jsx';
import { SourceStatusBadge } from '../components/StatusBadge.jsx';
import { episodeFullLabel, formatSeconds, formatFileSize } from '../lib/format.js';
import { EMBED_PLATFORMS, PLATFORM_LABELS, buildParserSrc } from '../lib/constants.js';

const PLAYBACK_PROXY_ERRORS = {
  'stream-token-expired': '站内播放地址已过期',
  'stream-ticket-expired': '站内播放凭据已失效',
  'stream-host-denied': '播放地址未通过代理安全校验',
  'manifest-host-denied': '清单里的分片地址未通过代理安全校验',
};

function hlsFailure(payload) {
  const status = payload.response?.code || payload.networkDetails?.status;
  let details;
  try {
    const xhr = payload.networkDetails;
    if (xhr?.getResponseHeader?.('Content-Type')?.includes('application/json')) {
      details = JSON.parse(xhr.responseText)?.error?.details;
    }
  } catch { /* 网关错误也可能没有 JSON 响应。 */ }
  const code = details?.code;
  const upstream = code === 'upstream-status' && Number.isInteger(details.status) ? details.status : null;
  const stage = payload.details?.startsWith('manifest') ? '网盘播放清单' : '网盘视频';
  const cause = PLAYBACK_PROXY_ERRORS[code] || (upstream ? `网盘源站返回 HTTP ${upstream}` : '');
  const detail = [cause || payload.details, status ? `HTTP ${status}` : ''].filter(Boolean).join(' · ');
  return {
    reason: detail ? `${stage}加载失败（${detail}）` : `${stage}加载失败`,
    refreshFirst: (status === 401 || status === 403 || upstream === 401 || upstream === 403)
      && code !== 'stream-host-denied' && code !== 'manifest-host-denied',
  };
}

export default function PlayerPage() {
  const { episodeId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const videoRef = useRef(null);
  const videoShellRef = useRef(null);
  const lastSaved = useRef(0);
  const playbackRef = useRef(null);
  const previousEpisodeId = useRef(episodeId);
  const [data, setData] = useState(null);
  const [episode, setEpisode] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sourceId, setSourceId] = useState(searchParams.get('source') || '');
  const [subtitleId, setSubtitleId] = useState('');
  const [subtitleSize, setSubtitleSize] = useState(() => {
    const saved = Number(localStorage.getItem('screening.subtitleSize'));
    return [0.8, 1, 1.25, 1.5].includes(saved) ? saved : 1;
  });
  const [subtitleDialog, setSubtitleDialog] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [theater, setTheater] = useState(false);
  const [saving, setSaving] = useState(false);
  const [playerError, setPlayerError] = useState('');
  const resumedRef = useRef(false);
  const markedRef = useRef('');
  const [parsers, setParsers] = useState([]);
  const [parserId, setParserId] = useState(() => localStorage.getItem('screening.parserId') || '');
  const [mode, setMode] = useState('embed');
  const [embed, setEmbed] = useState(null);
  const [embedError, setEmbedError] = useState('');
  const [manualMinutes, setManualMinutes] = useState('');
  const [stream, setStream] = useState(null);
  const [hlsAudio, setHlsAudio] = useState(null);
  const [qualityKey, setQualityKey] = useState(null);
  const [netdiskFixedQuality, setNetdiskFixedQuality] = useState(null);
  const [dashFailure, setDashFailure] = useState('');
  const [bilibiliCatalogue, setBilibiliCatalogue] = useState(null);
  const [bilibiliAttempt, setBilibiliAttempt] = useState(0);
  const refreshBilibiliRef = useRef(false);
  const [bilibiliMode, setBilibiliMode] = useState(() => localStorage.getItem('screening.bilibiliMode') || 'auto');
  const [netdiskMode, setNetdiskMode] = useState('transcode');
  const [embedNote, setEmbedNote] = useState('');
  const seekOnLoadRef = useRef(0);
  const netdiskRecoveryRef = useRef({ attempts: 0, tried: new Set() });
  const resumeNetdiskPlaybackRef = useRef(false);
  const [netdiskRecoveryNote, setNetdiskRecoveryNote] = useState('');
  const [netdisk, setNetdisk] = useState(null);
  const [netdiskFid, setNetdiskFid] = useState('');
  const [netdiskQueryFid, setNetdiskQueryFid] = useState('');
  const [netdiskLoading, setNetdiskLoading] = useState(false);
  const [netdiskAttempt, setNetdiskAttempt] = useState(0);
  const refreshNetdiskRef = useRef('');
  const [netdiskProgress, setNetdiskProgress] = useState([]);

  const rememberPosition = useCallback(() => {
    const video = videoRef.current;
    const current = playbackRef.current;
    if (!video || !current) return;
    if (Number.isFinite(video.currentTime)) current.position = video.currentTime;
    if (Number.isFinite(video.duration)) current.duration = video.duration;
  }, []);

  const flushProgress = useCallback(() => {
    const current = playbackRef.current;
    if (!current?.episode || !current.source) return;
    if (current.source.platform !== 'direct' && !current.stream) return;
    if (!Number.isFinite(current.position) || current.position <= 0) return;
    const payload = JSON.stringify({
      positionSeconds: current.position,
      durationSeconds: current.duration || 0,
      status: current.episode.progress.status === 'watched' ? 'watched' : 'watching',
      lastSourceId: current.source.id,
      lastSubtitleId: current.subtitle?.id || null,
      ...(current.netdiskFid ? { netdiskFid: current.netdiskFid } : {}),
    });
    fetch(`/api/progress/episodes/${current.episode.id}`, {
      method: 'PUT', credentials: 'same-origin', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body: payload,
    }).catch(() => {});
  }, []);

  const load = useCallback(async () => {
    try {
      const result = await api(`/progress/player/${episodeId}`);
      setData(result);
      setEpisode(result.episode);
      const direct = result.sources.filter((source) => source.platform === 'direct');
      const preferred = result.sources.find((source) => String(source.id) === String(searchParams.get('source')))
        || result.sources.find((source) => source.id === result.episode.progress.lastSourceId)
        || direct[0] || result.sources[0];
      if (preferred) {
        setSourceId(String(preferred.id));
        if (preferred.id === result.episode.progress.lastSourceId && result.episode.progress.lastNetdiskFid) {
          setNetdiskQueryFid(result.episode.progress.lastNetdiskFid);
          setNetdiskFid(result.episode.progress.lastNetdiskFid);
        }
      }
      setNetdiskProgress(result.netdiskProgress || []);
      const defaultSubtitle = result.subtitles.find((sub) => sub.id === result.episode.progress.lastSubtitleId)
        || result.subtitles.find((sub) => sub.isDefault && sub.hasFile && ['srt', 'vtt', 'sup'].includes(sub.format))
        || result.subtitles.find((sub) => sub.hasFile && ['srt', 'vtt', 'sup'].includes(sub.format));
      setSubtitleId(defaultSubtitle ? String(defaultSubtitle.id) : '');
    } catch (err) { setError(err.message); } finally { setLoading(false); }
  }, [episodeId, searchParams]);

  useEffect(() => {
    if (previousEpisodeId.current !== episodeId) {
      flushProgress();
      previousEpisodeId.current = episodeId;
      setData(null);
      setEpisode(null);
      setLoading(true);
      setError('');
      lastSaved.current = 0;
      playbackRef.current = null;
      setNetdiskQueryFid('');
      setNetdiskFid('');
      setNetdiskProgress([]);
      setSubtitleDialog(false);
    }
    load();
  }, [episodeId]); // 仅在路由分集变化时刷新；flushProgress 使用稳定的播放引用。

  useEffect(() => {
    function onPageHide() {
      rememberPosition();
      flushProgress();
    }
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      rememberPosition();
      flushProgress();
    };
  }, [rememberPosition, flushProgress]);

  useEffect(() => {
    let cancelled = false;
    api('/parsers').then((result) => {
      if (cancelled) return;
      const list = result.parsers || [];
      setParsers(list);
      setParserId((current) => (list.some((item) => String(item.id) === String(current))
        ? current
        : list[0] ? String(list[0].id) : ''));
    }).catch(() => { if (!cancelled) setParsers([]); });
    return () => { cancelled = true; };
  }, []);

  const source = data?.sources.find((item) => String(item.id) === String(sourceId));
  const isNetdiskSource = source?.platform === 'netdisk'
    || /^https:\/\/(pan\.quark\.cn|drive\.uc\.cn)\//i.test(source?.url || '');
  const playableSubtitles = data?.subtitles.filter((item) => item.hasFile && ['srt', 'vtt', 'sup'].includes(item.format)) || [];
  const subtitle = data?.subtitles.find((item) => String(item.id) === String(subtitleId));

  useEffect(() => {
    playbackRef.current = { ...playbackRef.current, episode, source, subtitle, stream: Boolean(stream), netdiskFid: isNetdiskSource ? netdiskFid : '' };
  }, [episode, source, subtitle, stream, netdiskFid, isNetdiskSource]);

  useEffect(() => {
    if (!episode || !source || source.platform === 'direct') return;
    if (mode !== 'embed' || !embed) return;
    const key = `${episode.id}:${source.id}`;
    if (markedRef.current === key) return;
    markedRef.current = key;
    if (episode.progress.status === 'watched') return;
    api(`/progress/episodes/${episode.id}`, { method: 'PUT', body: { status: 'watching', lastSourceId: source.id } })
      .then((result) => setEpisode((old) => (old?.id === result.episode.id ? result.episode : old)))
      .catch(() => {});
  }, [episode, source, embed, mode]);

  const saveProgress = useCallback(async (final = false) => {
    const video = videoRef.current;
    const current = playbackRef.current;
    if (!video || !current?.episode || !current.source) return;
    if (current.source.platform !== 'direct' && !current.stream) return;
    if (!Number.isFinite(video.currentTime) || video.currentTime <= 0) return;
    const now = Date.now();
    if (!final && now - lastSaved.current < 8000) return;
    lastSaved.current = now;
    const position = video.currentTime;
    const duration = Number.isFinite(video.duration) ? video.duration : current.episode.progress.durationSeconds;
    current.position = position;
    current.duration = duration;
    setSaving(true);
    try {
      const result = await api(`/progress/episodes/${current.episode.id}`, {
        method: 'PUT',
        body: {
          positionSeconds: position,
          durationSeconds: duration,
          status: position > 0 ? 'watching' : current.episode.progress.status,
          lastSourceId: current.source.id,
          lastSubtitleId: current.subtitle?.id || null,
          ...(current.netdiskFid ? { netdiskFid: current.netdiskFid } : {}),
        },
      });
      setEpisode((old) => old?.id === result.episode.id ? result.episode : old);
      if (current.netdiskFid) {
        setNetdiskProgress((old) => {
          const rest = old.filter((item) => !(item.sourceId === current.source.id && item.fid === current.netdiskFid));
          return [...rest, {
            sourceId: current.source.id,
            fid: current.netdiskFid,
            positionSeconds: position,
            durationSeconds: duration,
            updatedAt: new Date().toISOString(),
          }];
        });
      }
    } catch (err) {
      if (final) toast(`进度保存失败：${err.message}`, 'error');
    } finally { setSaving(false); }
  }, [toast]);

  useEffect(() => {
    resumedRef.current = false;
    seekOnLoadRef.current = 0;
    lastSaved.current = 0;
    setPlayerError('');
    setMode('embed');
    setEmbed(null);
    setEmbedError('');
    setEmbedNote('');
    setStream(null);
    setQualityKey(null);
    setNetdiskFixedQuality(null);
    setDashFailure('');
    setBilibiliCatalogue(null);
    setManualMinutes('');
    setNetdisk(null);
    setNetdiskLoading(false);
    resetNetdiskRecovery();
    // 注意：不要在这里清空 netdiskQueryFid。
    // 首次加载恢复上次选择的文件时，sourceId 也会变化，清空会覆盖恢复值。
  }, [sourceId]);

  useEffect(() => {
    if (!source) return undefined;
    let cancelled = false;
    async function prepare() {
      if (isNetdiskSource) {
        setNetdiskLoading(true);
        const refreshMode = refreshNetdiskRef.current;
        const refresh = refreshMode ? `&refresh=${refreshMode}` : '';
        refreshNetdiskRef.current = '';
        const previousFailure = refreshMode === 'stream' ? netdiskRecoveryRef.current.reason : '';
        try {
          const fidQuery = netdiskQueryFid ? `&fid=${encodeURIComponent(netdiskQueryFid)}` : '';
          const pwdQuery = source.extractCode ? `&pwd=${encodeURIComponent(source.extractCode)}` : '';
          const qualityQuery = netdiskMode === 'download'
            ? '&quality=download'
            : (qualityKey ? `&quality=${encodeURIComponent(qualityKey)}` : '');
          const result = await api(`/lookup/netdisk?url=${encodeURIComponent(source.url)}${fidQuery}${pwdQuery}${qualityQuery}${refresh}`);
          if (cancelled) return;
          setNetdisk(result);
          setEmbedError('');
          setNetdiskFid(result.selectedFid || '');
          if (result.streamUrl) {
            setStream({
              src: result.streamUrl,
              qualities: result.qualities || [],
              currentKey: result.currentKey || 'original',
              hls: result.hls === true,
              mediaInfo: result.mediaInfo,
              durationSeconds: null,
            });
            setEmbed(null);
            setEmbedNote('');
            setPlayerError('');
          } else {
            setStream(null);
            const reason = result.playError || '暂时无法获取网盘播放地址';
            setEmbedNote(result.downloadUrl ? result.playNotice : previousFailure ? `${previousFailure}；重新取链失败：${reason}` : reason);
          }
        } catch (err) {
          if (!cancelled) {
            setNetdisk(null);
            setStream(null);
            const reason = err.status === 502 && err.message === '请求失败（502）'
              ? '服务网关返回 HTTP 502，请稍后重试'
              : err.message;
            setEmbedError(previousFailure ? `${previousFailure}；重新取链失败：${reason}` : reason);
          }
        } finally {
          if (!cancelled) setNetdiskLoading(false);
        }
        return;
      }
      if (source.platform === 'bilibili') {
        try {
          // 播放方式：auto=服务端优先使用 MP4 直链；d=强制 DASH 分片；
          // m80=MP4 直链（≤1080P）；embed=官方内嵌播放器。手动选过的清晰度优先于方式。
          const qnParam = qualityKey ? String(qualityKey) : (bilibiliMode === 'dash' ? 'd' : bilibiliMode === 'mp4' ? 'm80' : '');
          const query = qnParam ? `&qn=${encodeURIComponent(qnParam)}` : '';
          const refresh = refreshBilibiliRef.current ? '&refresh=1' : '';
          refreshBilibiliRef.current = false;
          const result = await api(`/lookup/bilibili?url=${encodeURIComponent(source.url)}${query}${refresh}`);
          if (cancelled) return;
          setBilibiliCatalogue({ sourceId: source.id, qualities: result.qualities || [],
            notice: result.qualityNotice || '', error: result.streamError || '' });
          if (result.supported === false) {
            setEmbedError('这个 B 站链接（番剧等）暂不支持站内播放，请前往原平台观看。');
            return;
          }
          if (bilibiliMode === 'embed' && result.embedUrl) {
            setStream(null);
            setEmbed({ kind: 'bilibili', src: result.embedUrl, canonicalUrl: result.canonicalUrl });
            setMode('embed');
            setEmbedNote('使用 B 站官方内嵌播放器，清晰度与倍速由 B 站控制。');
            return;
          }
          if (result.mode === 'stream' && (result.streamUrl || result.videoUrl)) {
            setStream({
              src: result.streamUrl,
              streamType: result.streamType || 'mp4',
              videoUrl: result.videoUrl,
              audioUrl: result.audioUrl,
              videoCodecs: result.videoCodecs,
              audioCodecs: result.audioCodecs,
              hdr: result.hdr === true,
              qualities: result.qualities || [],
              currentKey: result.currentKey,
              durationSeconds: result.durationSeconds,
              videoTitle: result.videoTitle,
              qualityNotice: result.qualityNotice || '',
              posterUrl: result.posterUrl,
              embedUrl: result.embedUrl,
              canonicalUrl: result.canonicalUrl,
            });
            setEmbed(null);
            setEmbedNote('');
            setPlayerError('');
            return;
          }
          const current = playbackRef.current;
          if (current?.source?.id === source.id && current.stream && !dashFailure) return;
          setStream(null);
          setEmbed({ kind: 'bilibili', src: result.embedUrl, canonicalUrl: result.canonicalUrl });
          setEmbedNote(result.streamError || '');
        } catch (err) {
          if (!cancelled) setEmbedError(err.message);
        }
        return;
      }
      if (source.platform === 'weibo') {
        try {
          const qualityQuery = qualityKey ? `&quality=${encodeURIComponent(qualityKey)}` : '';
          const result = await api(`/lookup/weibo?url=${encodeURIComponent(source.url)}${qualityQuery}`);
          if (cancelled) return;
          if (result.supported && result.streamUrl) {
            setStream({
              src: result.streamUrl,
              qualities: result.qualities || [],
              currentKey: result.currentKey ?? null,
              durationSeconds: result.duration ?? null,
              videoTitle: '',
              posterUrl: '',
            });
            setEmbed(null);
            setEmbedNote('');
            return;
          }
          setStream(null);
          setEmbedNote(result.message || '微博解析失败');
        } catch (err) {
          if (!cancelled) setEmbedNote(err.message);
        }
      }
      if (!EMBED_PLATFORMS.includes(source.platform)) return;
      const parser = parsers.find((item) => String(item.id) === String(parserId)) || parsers[0];
      if (!parser) {
        setEmbedError('管理员尚未配置解析接口，暂时无法站内解析播放。');
        return;
      }
      setEmbed({ kind: 'parser', src: buildParserSrc(parser.urlTemplate, source.url), parserId: parser.id, parserName: parser.name });
    }
    prepare();
    return () => { cancelled = true; };
  }, [source, parsers, parserId, qualityKey, bilibiliMode, bilibiliAttempt, netdiskMode, netdiskQueryFid, netdiskAttempt, isNetdiskSource]);

  const reloadNetdisk = useCallback((refreshMode) => {
    const video = videoRef.current;
    if (video?.currentTime > 0) seekOnLoadRef.current = video.currentTime;
    resumedRef.current = false;
    lastSaved.current = 0;
    setPlayerError('');
    setEmbedError('');
    setEmbedNote('');
    setStream(null);
    if (netdiskFid) setNetdiskQueryFid(netdiskFid);
    refreshNetdiskRef.current = refreshMode;
    setNetdiskAttempt((attempt) => attempt + 1);
  }, [netdiskFid]);

  useEffect(() => {
    const video = videoRef.current;
    if (!isNetdiskSource || !video || !stream?.src || stream.currentKey === 'download') return undefined;
    let cancelled = false;
    let failed = false;
    let instance;
    let watchdog;
    let playedSinceRecovery = 0;
    let lastPlaybackTime = video.currentTime;
    let waitingSince = 0;
    let waitingEvents = [];
    let hasPlayed = false;
    let startupBegan = 0;
    let startupProgress = 0;
    let startupCheck = null;
    const diagnosticController = new AbortController();
    let diagnosing = false;

    function onProgress() {
      const elapsed = video.currentTime - lastPlaybackTime;
      lastPlaybackTime = video.currentTime;
      if (video.seeking || video.paused || elapsed <= 0 || elapsed > 2) return;
      playedSinceRecovery += elapsed;
      hasPlayed = true;
      if (playedSinceRecovery >= 30) {
        netdiskRecoveryRef.current = { attempts: 0, tried: new Set() };
        playedSinceRecovery = 0;
      }
    }

    function fail(reason, refreshFirst = false, retainQuality = false) {
      if (cancelled || failed) return;
      failed = true;
      clearTimeout(watchdog);
      const recovery = netdiskRecoveryRef.current;
      if (recovery.attempts >= 2) {
        resumeNetdiskPlaybackRef.current = false;
        setNetdiskRecoveryNote('');
        setPlayerError(`${reason}。${netdiskFixedQuality || retainQuality ? '已保留当前画质，重试仍未成功，可重新解析或手动切换画质。' : '自动重试仍未成功，可重新解析或切到下载直链。'}`);
        return;
      }

      const keepQuality = retainQuality || (refreshFirst && recovery.attempts === 0);
      recovery.attempts += 1;
      recovery.reason = reason;
      recovery.tried.add(stream.currentKey);
      const rank = stream.qualities.findIndex((item) => item.key === stream.currentKey);
      const lower = !netdiskFixedQuality && !keepQuality && stream.qualities.slice(rank + 1)
        .find((item) => item.key !== 'original' && item.key !== 'download' && !recovery.tried.has(item.key));
      if (lower) {
        recovery.tried.add(lower.key);
        setQualityKey(lower.key);
      } else {
        setQualityKey(stream.currentKey);
      }
      resumeNetdiskPlaybackRef.current ||= !video.paused;
      setNetdiskRecoveryNote(lower ? `${reason}，正在尝试 ${lower.label}。` : `${reason}，正在重新获取播放地址。`);
      reloadNetdisk('stream');
    }

    function onReady() {
      clearTimeout(watchdog);
      clearInterval(startupCheck);
      setNetdiskRecoveryNote('');
    }

    function watchProgressiveStartup() {
      if (stream.hls || video.paused || video.readyState >= 2) return;
      clearInterval(startupCheck);
      startupBegan = startupProgress = performance.now();
      let explainedStartup = false;
      startupCheck = setInterval(() => {
        if (video.paused || video.readyState >= 2) return;
        const now = performance.now();
        // 元数据解析前 progress 事件可能稀疏，不能把15秒没事件视为断流。
        const idleLimit = video.readyState === 0 ? 90000 : 30000;
        if (!explainedStartup && now - startupBegan >= 5000) {
          explainedStartup = true;
          const label = stream.qualities.find((item) => item.key === stream.currentKey)?.label || '当前画质';
          setNetdiskRecoveryNote(`正在加载视频头部和起播数据，保持 ${label}，请稍候…`);
        }
        if (now - startupProgress >= idleLimit || now - startupBegan >= 120000) {
          clearInterval(startupCheck);
          fail('网盘视频起播等待超时', false, true);
        }
      }, 1000);
    }

    function onStartupProgress() {
      startupProgress = performance.now();
    }

    function onPauseStartup() {
      if (!stream.hls) clearInterval(startupCheck);
    }

    function onWaiting() {
      if (!hasPlayed || video.paused || video.seeking || video.ended) return;
      const now = performance.now();
      waitingSince ||= now;
      waitingEvents = waitingEvents.filter((time) => now - time < 60000);
      waitingEvents.push(now);
      if (waitingEvents.length >= 3) fail('网盘视频频繁缓冲，正在调整画质');
    }

    function onPlaying() {
      hasPlayed = true;
      waitingSince = 0;
    }

    function onSeek() {
      waitingSince = 0;
      waitingEvents = [];
    }

    const bufferingCheck = setInterval(() => {
      if (video.paused || video.seeking || video.ended) {
        waitingSince = 0;
        return;
      }
      if (waitingSince && performance.now() - waitingSince >= 12000) {
        fail('网盘视频缓冲时间过长');
      }
    }, 1000);

    async function onMediaError() {
      if (cancelled || failed || diagnosing) return;
      diagnosing = true;
      const code = video.error?.code;
      const message = video.error?.code === 3
        ? '浏览器无法解码这一路网盘视频'
        : video.error?.code === 4 ? '浏览器无法打开这一路网盘视频' : '网盘视频数据无法加载';
      if (code === 3 || code === 4) {
        setNetdiskRecoveryNote('正在检查视频响应和浏览器兼容性…');
        const result = await inspectMediaResponse(stream.src, diagnosticController.signal);
        if (cancelled || failed) return;
        if (result.media) {
          // 文件头可以读取，仍可能是后续字节请求中断。保留画质并使用有限恢复次数。
          fail('视频头部可读取，但播放请求中断或设备无法解码', true, true);
          return;
        }
        fail(result.reason, result.refreshFirst, !hasPlayed);
      } else {
        fail(message, code === 2, !hasPlayed);
      }
    }

    video.addEventListener('waiting', onWaiting);
    video.addEventListener('play', watchProgressiveStartup);
    video.addEventListener('pause', onPauseStartup);
    video.addEventListener('progress', onStartupProgress);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('seeking', onSeek);
    video.addEventListener('timeupdate', onProgress);
    video.addEventListener('loadeddata', onReady);
    video.addEventListener('error', onMediaError);
    if (stream.hls) watchdog = setTimeout(() => {
      if (video.readyState < 2) fail('网盘视频长时间未开始缓冲', false, true);
    }, 15000);
    else watchProgressiveStartup();

    if (stream.hls) (async () => {
      try {
        const { default: Hls } = await import('hls.js');
        if (cancelled) return;
        if (Hls.isSupported()) {
          instance = new Hls({
            maxBufferLength: 60,
            maxMaxBufferLength: 90,
            maxBufferSize: 64 * 1024 * 1024,
            backBufferLength: 30,
          });
          instance.on(Hls.Events.ERROR, (_event, payload) => {
            if (!payload?.fatal || cancelled) return;
            const { reason, refreshFirst } = hlsFailure(payload);
            console.error('[hls]', reason);
            fail(reason, refreshFirst);
          });
          setHlsAudio({ stream, instance });
          instance.loadSource(stream.src);
          instance.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = stream.src;
        } else {
          clearTimeout(watchdog);
          setNetdiskRecoveryNote('');
          setPlayerError('当前浏览器不支持网盘转码播放。可切到下载直链，或用支持 HLS 的浏览器打开。');
        }
      } catch {
        if (!cancelled) fail('网盘播放组件加载失败');
      }
    })();

    return () => {
      cancelled = true;
      diagnosticController.abort();
      clearTimeout(watchdog);
      clearInterval(bufferingCheck);
      clearInterval(startupCheck);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('play', watchProgressiveStartup);
      video.removeEventListener('pause', onPauseStartup);
      video.removeEventListener('progress', onStartupProgress);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('seeking', onSeek);
      video.removeEventListener('timeupdate', onProgress);
      video.removeEventListener('loadeddata', onReady);
      video.removeEventListener('error', onMediaError);
      if (instance) {
        setHlsAudio((current) => current?.instance === instance ? null : current);
        instance.destroy();
      }
    };
  }, [stream, reloadNetdisk, isNetdiskSource, netdiskFixedQuality]);

  function resetNetdiskRecovery() {
    netdiskRecoveryRef.current = { attempts: 0, tried: new Set() };
    resumeNetdiskPlaybackRef.current = false;
    setNetdiskRecoveryNote('');
  }

  function changeSource(nextSourceId) {
    if (String(nextSourceId) === String(sourceId)) return;
    rememberPosition();
    flushProgress();
    lastSaved.current = 0;
    setNetdisk(null);
    setNetdiskFid('');
    setNetdiskQueryFid('');
    setSourceId(String(nextSourceId));
  }

  function onLoadedMetadata() {
    const video = videoRef.current;
    if (!video || !episode) return;
    video.playbackRate = speed;
    let savedPosition = episode.progress.positionSeconds;
    let savedDuration = episode.progress.durationSeconds;
    if (isNetdiskSource && netdiskFid) {
      const perFile = netdiskProgress.find((item) => item.sourceId === source?.id && item.fid === netdiskFid);
      if (perFile) {
        savedPosition = perFile.positionSeconds;
        savedDuration = perFile.durationSeconds;
      } else {
        // 新选择的网盘文件不能继承上一个文件的播放位置。
        savedPosition = 0;
        savedDuration = 0;
      }
    }
    if (seekOnLoadRef.current > 0) {
      const target = seekOnLoadRef.current;
      seekOnLoadRef.current = 0;
      resumedRef.current = true;
      video.currentTime = target;
      return;
    }
    if (resumedRef.current) return;
    resumedRef.current = true;
    if (savedPosition > 5 && (!savedDuration || savedPosition < savedDuration * 0.95)) {
      video.currentTime = savedPosition;
      toast(`已从 ${formatSeconds(savedPosition)} 继续`);
    }
  }

  function onTimeUpdate() {
    rememberPosition();
    saveProgress();
  }

  async function markWatched() {
    const video = videoRef.current;
    try {
      const result = await api(`/progress/episodes/${episode.id}`, {
        method: 'PUT',
        body: {
          status: 'watched', manuallyCompleted: true,
          positionSeconds: video?.currentTime || episode?.progress.positionSeconds || 0,
          durationSeconds: video?.duration || episode?.progress.durationSeconds || 0,
          lastSourceId: source?.id, lastSubtitleId: subtitle?.id || null,
        },
      });
      setEpisode(result.episode);
      toast('已标记为看过');
    } catch (err) { toast(err.message, 'error'); }
  }

  async function saveManualProgress(seconds) {
    if (!episode) return;
    const position = Math.max(0, Math.round(seconds));
    try {
      const result = await api(`/progress/episodes/${episode.id}`, {
        method: 'PUT',
        body: {
          positionSeconds: position,
          durationSeconds: 0,
          status: 'watching',
          lastSourceId: source?.id,
          lastSubtitleId: subtitle?.id || null,
        },
      });
      setEpisode(result.episode);
      toast(`已记录到 ${formatSeconds(position)}`);
    } catch (err) { toast(err.message, 'error'); }
  }

  function submitManualMinutes(event) {
    event.preventDefault();
    const minutes = Number(manualMinutes);
    if (!Number.isFinite(minutes) || minutes < 0) {
      toast('请输入有效的分钟数', 'error');
      return;
    }
    saveManualProgress(minutes * 60);
  }

  function chooseParser(nextId) {
    setParserId(String(nextId));
    localStorage.setItem('screening.parserId', String(nextId));
  }

  function changeQuality(nextKey) {
    if (isNetdiskSource) {
      resetNetdiskRecovery();
      setNetdiskFixedQuality(nextKey === 'auto' ? null : String(nextKey));
    }
    const video = videoRef.current;
    seekOnLoadRef.current = Number.isFinite(video?.currentTime) ? video.currentTime : 0;
    resumedRef.current = false;
    lastSaved.current = 0;
    setDashFailure('');
    if (source?.platform === 'bilibili') {
      const candidate = bilibiliCatalogue?.qualities.find((item) => item.key === nextKey);
      if (candidate?.needsRefresh || qualityKey === nextKey) {
        refreshBilibiliRef.current = true;
        setBilibiliAttempt((value) => value + 1);
      }
    }
    setQualityKey(isNetdiskSource && nextKey === 'auto' ? null : String(nextKey));
  }

  function refreshBilibiliPlayback() {
    const video = videoRef.current;
    if (video?.currentTime > 0) seekOnLoadRef.current = video.currentTime;
    setPlayerError('');
    setDashFailure('');
    refreshBilibiliRef.current = true;
    setBilibiliAttempt((value) => value + 1);
  }

  function changeBilibiliMode(nextMode) {
    if (String(nextMode) === String(bilibiliMode)) return;
    const video = videoRef.current;
    seekOnLoadRef.current = Number.isFinite(video?.currentTime) ? video.currentTime : 0;
    resumedRef.current = false;
    lastSaved.current = 0;
    setPlayerError('');
    setStream(null);
    setEmbed(null);
    setEmbedError('');
    setEmbedNote('');
    setQualityKey(null);
    setDashFailure('');
    setBilibiliMode(String(nextMode));
    localStorage.setItem('screening.bilibiliMode', String(nextMode));
  }

  function changeNetdiskMode(nextMode) {
    if (String(nextMode) === String(netdiskMode)) return;
    resetNetdiskRecovery();
    const video = videoRef.current;
    seekOnLoadRef.current = Number.isFinite(video?.currentTime) ? video.currentTime : 0;
    resumedRef.current = false;
    lastSaved.current = 0;
    setPlayerError('');
    setStream(null);
    setQualityKey(null);
    setNetdiskMode(String(nextMode));
    setNetdiskFixedQuality(null);
  }

  function refreshNetdiskPlayback() {
    resetNetdiskRecovery();
    reloadNetdisk('1');
  }

  function changeNetdiskFile(nextFid) {
    if (String(nextFid) === String(netdiskFid)) return;
    resetNetdiskRecovery();
    rememberPosition();
    flushProgress();
    seekOnLoadRef.current = 0;
    resumedRef.current = false;
    lastSaved.current = 0;
    setPlayerError('');
    setStream(null);
    setNetdiskFid(String(nextFid));
    setNetdiskQueryFid(String(nextFid));
  }

  function useImportedSubtitle(imported) {
    if (String(imported.episodeId) !== previousEpisodeId.current) return;
    setData((current) => current && {
      ...current,
      subtitles: [imported, ...current.subtitles.filter((item) => item.id !== imported.id)],
    });
    setSubtitleId(String(imported.id));
    setSubtitleDialog(false);
    toast('已添加夸克字幕');
  }

  function changeSpeed(value) {
    const rate = Number(value);
    setSpeed(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
  }

  if (loading) return <Spinner label="正在准备播放器…" />;
  if (error || !data) return <EmptyState title="无法播放这一集" description={error} action={<Link to="/" className="button button-secondary">返回首页</Link>} />;

  const currentBilibiliCatalogue = source?.platform === 'bilibili' && bilibiliCatalogue?.sourceId === source.id
    ? bilibiliCatalogue : null;
  const qualityOptions = currentBilibiliCatalogue?.qualities ?? stream?.qualities ?? netdisk?.qualities ?? [];
  const hasSiteSubtitles = Boolean(subtitle?.hasFile && ['srt', 'vtt', 'sup'].includes(subtitle.format)
    && (stream || source?.platform === 'direct'));
  const useSubtitleFullscreen = hasSiteSubtitles && document.fullscreenEnabled;
  function toggleSubtitleFullscreen() {
    const shell = videoShellRef.current;
    if (!shell?.requestFullscreen) return;
    const action = document.fullscreenElement === shell
      ? document.exitFullscreen() : shell.requestFullscreen();
    action.catch(() => toast('无法切换带字幕全屏，可尝试影院模式', 'error'));
  }
  function chooseSubtitleSize(event) {
    const size = Number(event.target.value);
    localStorage.setItem('screening.subtitleSize', String(size));
    setSubtitleSize(size);
  }

  return (
    <div className="player-page page-enter">
      <div className="player-topline">
        <button className="back-link" onClick={() => navigate(`/titles/${episode.titleId}`)}><ArrowLeft size={16} />返回作品详情</button>
        <span className={`save-indicator ${saving ? 'saving' : ''}`}><i />{saving ? '保存进度中…' : '进度自动保存'}</span>
      </div>
      <header className="player-title-block">
        <div>
          <h1>{episode.titleName}</h1>
          <p>{episode.titleKind === 'movie' ? episode.title || '正片' : episodeFullLabel(episode, episode.titleKind)}{episode.airDate && ` · ${episode.airDate}`}</p>
        </div>
        <button className="button button-glass" onClick={markWatched}><CheckCircle2 size={17} />标记已看</button>
      </header>
      <div className={`player-layout${theater && (stream || source?.platform === 'direct') ? ' player-layout-theater' : ''}`}>
        <div className="player-main">
          <div className="video-shell" ref={videoShellRef} style={{ '--subtitle-size': subtitleSize }}>
            {stream?.streamType === 'dash' ? (
              <DashPlayer
                key={`${source.id}:${stream.currentKey}:${netdiskQueryFid || ''}`}
                stream={stream}
                videoRef={videoRef}
                subtitle={subtitle}
                controlsList={useSubtitleFullscreen ? 'nofullscreen' : undefined}
                onLoadedMetadata={onLoadedMetadata}
                onTimeUpdate={onTimeUpdate}
                onPause={() => { rememberPosition(); saveProgress(true); }}
                onEnded={markWatched}
                onError={(message) => {
                  // DASH 分片流播放失败时，先尝试 MP4 直链，最后再回退内嵌播放器。
                  if (stream?.streamType === 'dash' && !dashFailure && source?.platform === 'bilibili') {
                    const reason = message || 'DASH 分片加载失败';
                    setDashFailure(reason);
                    setPlayerError(`${reason}。正在尝试 MP4 直链…`);
                    setQualityKey('m80');
                    return;
                  }
                  if (stream?.embedUrl && source?.platform === 'bilibili') {
                    setStream(null);
                    setEmbed({ kind: 'bilibili', src: stream.embedUrl, canonicalUrl: stream.canonicalUrl });
                    setMode('embed');
                    setEmbedNote('高清分片流加载失败，已自动切换为内嵌播放（清晰度与倍速受限）。');
                    return;
                  }
                  setPlayerError(message || 'B 站视频流加载失败：可能是 Cookie 已失效、地址过期或网络受限。');
                }}
              />
            ) : source?.platform === 'direct' || stream ? (
              <video
                key={`${source.id}:${stream ? stream.currentKey : 'direct'}:${netdiskQueryFid || ''}`}
                ref={videoRef}
                src={stream ? (stream.hls ? undefined : stream.src) : source.url}
                controls
                controlsList={useSubtitleFullscreen ? 'nofullscreen' : undefined}
                playsInline
                onLoadedMetadata={onLoadedMetadata}
                onLoadedData={() => {
                  if (!isNetdiskSource) return;
                  setNetdiskRecoveryNote('');
                  if (resumeNetdiskPlaybackRef.current) {
                    resumeNetdiskPlaybackRef.current = false;
                    videoRef.current?.play().catch(() => {});
                  }
                }}
                onTimeUpdate={onTimeUpdate}
                onPause={() => { rememberPosition(); saveProgress(true); }}
                onEnded={markWatched}
                onError={() => {
                  if (isNetdiskSource && stream?.currentKey !== 'download') return;
                  // B 站真实流失败时自动退回内嵌播放器，而不是让用户停在报错画面。
                  if (stream?.embedUrl && source?.platform === 'bilibili') {
                    setStream(null);
                    setEmbed({ kind: 'bilibili', src: stream.embedUrl, canonicalUrl: stream.canonicalUrl });
                    setMode('embed');
                    setEmbedNote('真实视频流加载失败，已自动切换为内嵌播放（清晰度与倍速受限）。');
                    return;
                  }
                  setPlayerError(stream
                    ? (isNetdiskSource
                      ? '浏览器无法播放这个原文件。可切回转码播放，或在夸克中打开。'
                      : '微博视频流加载失败：可能是地址过期、源被删除或网络受限。可稍后重试，或改用其他来源/原平台观看。')
                    : '无法加载这个直链。可能是地址失效、跨域限制、需要登录，或视频编码不受浏览器支持。请尝试其他来源或在外部播放器中打开。');
                }}
              >
                <SubtitleTrack subtitle={subtitle} />
                你的浏览器不支持 HTML5 视频播放。
              </video>
            ) : mode === 'embed' && embed ? (
              <iframe
                className="embed-frame"
                src={embed.src}
                title="站内播放器"
                allow="fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
                referrerPolicy="no-referrer"
              />
            ) : (
              <div className="external-player-placeholder">
                <span className="external-player-icon"><ExternalLink size={34} /></span>
                <h2>{source ? `前往${PLATFORM_LABELS[source.platform]}观看` : '这一集还没有可用片源'}</h2>
                <p>{source ? (netdiskLoading
                  ? netdiskRecoveryNote || '正在读取网盘分享并获取播放地址…'
                  : mode === 'external' && embed ? '已切换到原平台观看，可随时切回站内观看。' : embedError || embedNote || '站内解析暂时不可用，可以前往原平台观看。') : '添加微博、B站、网盘或直链后，就可以在这里观看。'}</p>
                {source && isNetdiskSource && netdisk?.downloadUrl && !netdiskLoading && (
                  <a href={netdisk.downloadUrl} download={netdisk.files.find((file) => file.fid === netdisk.selectedFid)?.name}
                    className="button button-primary button-large"><Download size={18} />下载原文件</a>
                )}
                {source && (!isNetdiskSource || !netdisk?.downloadUrl || netdiskLoading) && (
                  <a href={source.url} target="_blank" rel="noreferrer" className="button button-primary button-large">打开原平台<ExternalLink size={18} /></a>
                )}
                {!source && <Link to={`/titles/${episode.titleId}`} className="button button-primary">去添加片源</Link>}
              </div>
            )}
            {subtitle?.format === 'sup' && (stream || source?.platform === 'direct') && (
              <PgsSubtitle subtitleId={subtitle.id} videoRef={videoRef} size={subtitleSize}
                videoKey={`${source.id}:${stream?.videoUrl || stream?.src || source.url}:${netdiskQueryFid}`} />
            )}
            {hasSiteSubtitles && (
              <div className="video-subtitle-controls">
                <label>字幕大小
                  <select value={subtitleSize} onChange={chooseSubtitleSize}>
                    <option value={0.8}>小</option>
                    <option value={1}>标准</option>
                    <option value={1.25}>大</option>
                    <option value={1.5}>特大</option>
                  </select>
                </label>
                {useSubtitleFullscreen && (
                  <button type="button" className="button button-glass button-small" onClick={toggleSubtitleFullscreen}>
                    <span className="enter-subtitle-fullscreen">带字幕全屏</span>
                    <span className="exit-subtitle-fullscreen">退出全屏</span>
                  </button>
                )}
              </div>
            )}
            {stream && netdiskRecoveryNote && <p className="video-recovery-note" role="status">{netdiskRecoveryNote}</p>}
            {playerError && <div className="player-error"><Unlink2 size={18} /><p>{playerError}</p><a href={source.url} target="_blank" rel="noreferrer" className="button button-secondary button-small">外部打开</a><button className="icon-button subtle" onClick={() => setPlayerError('')}>×</button></div>}
          </div>

          {(stream || source?.platform === 'direct') && (
            <div className="player-glass-dock">
              <PlaybackBuffer videoRef={videoRef}
                videoKey={`${source.id}:${stream?.videoUrl || stream?.src || source.url}:${netdiskQueryFid}`} />
              <DesktopPlaybackTools key={stream?.videoUrl || stream?.src || source.url}
                videoRef={videoRef} shellRef={videoShellRef} theater={theater} isNetdisk={isNetdiskSource}
                hdr={Boolean(stream?.hdr || ['HDR（PQ）', 'HDR（HLG）', 'Dolby Vision'].includes(stream?.mediaInfo?.dynamicRange))}
                onToggleTheater={() => setTheater((enabled) => !enabled)} />
              <PlaybackInfo key={stream?.videoUrl || stream?.src || source.url} videoRef={videoRef}
                stream={stream} isNetdisk={isNetdiskSource}
                hls={hlsAudio?.stream === stream ? hlsAudio?.instance : null} />
            </div>
          )}

          {source && source.platform !== 'direct' && !stream && !isNetdiskSource && (
            <div className="embed-toolbar">
              <div className="segmented-control">
                <button className={mode === 'embed' ? 'active' : ''} onClick={() => setMode('embed')} disabled={!embed}>站内观看</button>
                <button className={mode === 'external' ? 'active' : ''} onClick={() => setMode('external')}>原平台</button>
              </div>
              {mode === 'embed' && embed?.kind === 'parser' && parsers.length > 1 && (
                <label className="embed-parser-select">
                  <span>解析接口</span>
                  <select value={String(parserId)} onChange={(e) => chooseParser(e.target.value)}>
                    {parsers.map((item) => <option key={item.id} value={String(item.id)}>{item.name}</option>)}
                  </select>
                </label>
              )}
              {mode === 'embed' && embed && (
                <span className="muted">
                  {embed.kind === 'bilibili' ? 'B 站官方内嵌播放器' : `第三方解析接口「${embed.parserName}」`}，无法自动读取播放进度，可手动记录。
                  {embedNote && `（${embedNote}）`}
                </span>
              )}
            </div>
          )}

          {stream && source?.platform !== 'direct' && (
            <p className="subtitle-support-note">
              {source.platform === 'bilibili'
                ? 'B 站真实流播放：已使用本机配置的 Cookie，可切换清晰度，进度自动保存。'
                : isNetdiskSource
                  ? `${netdisk?.providerLabel || '网盘'}站内播放：可切换清晰度，直链有时效，失效后重新打开本页即可；进度自动保存。`
                  : '微博真实流播放：进度自动保存，可叠加本站字幕。'}
            </p>
          )}

          <div className="player-controls-panel">
            <label><span>片源</span><select value={sourceId} onChange={(e) => changeSource(e.target.value)}>{data.sources.map((item, index) => <option key={item.id} value={item.id}>{PLATFORM_LABELS[item.platform]} · {item.quality || item.groupName || `来源 ${index + 1}`}</option>)}</select></label>
            <label><span>字幕</span><select value={subtitleId} onChange={(e) => setSubtitleId(e.target.value)} disabled={!playableSubtitles.length}><option value="">不加载字幕</option>{playableSubtitles.map((item) => <option key={item.id} value={item.id}>{item.groupName || item.fileName || '字幕'}{item.variant === 'traditional' ? ' · 繁体' : item.variant === 'simplified' ? ' · 简体' : ''} · {item.format.toUpperCase()}</option>)}</select></label>
            {qualityOptions.length > 0 && (source?.platform !== 'bilibili' || bilibiliMode !== 'embed') && (
              <label><span>{isNetdiskSource && netdiskFixedQuality ? '清晰度 · 固定' : '清晰度'}</span><select value={isNetdiskSource ? netdiskFixedQuality || 'auto' : qualityOptions.some((item) => item.key === stream?.currentKey) ? stream.currentKey : ''} disabled={isNetdiskSource && netdiskLoading} onChange={(e) => changeQuality(e.target.value)}>
                {isNetdiskSource && <option value="auto">自动{!netdiskFixedQuality ? ` · ${(stream?.qualities || netdisk?.qualities || []).find((item) => item.key === (stream?.currentKey || netdisk?.currentKey))?.label || ''}` : ''}</option>}
                {!isNetdiskSource && <option value="" disabled>选择清晰度</option>}
                {qualityOptions.map((item) => {
                const unsupported = item.videoCodecs && !mediaTypeSupported(`video/mp4; codecs="${item.videoCodecs}"`);
                return <option key={item.key} value={item.key} disabled={Boolean(unsupported)}>{item.label}{unsupported ? ' · 浏览器不支持' : item.needsRefresh ? ' · 可重试' : ''}</option>;
              })}</select></label>
            )}
            {source?.platform === 'bilibili' && (
              <label><span>播放方式</span><select value={bilibiliMode} onChange={(e) => changeBilibiliMode(e.target.value)}>
                <option value="auto">自动（兼容优先）</option>
                <option value="dash">DASH 分片（1080P / 4K / HDR）</option>
                <option value="mp4">MP4 直链（≤1080P）</option>
                <option value="embed">官方内嵌播放器</option>
              </select></label>
            )}
            <label><span>倍速</span><select value={speed} onChange={(e) => changeSpeed(e.target.value)} disabled={source?.platform !== 'direct' && !stream}><option value="0.75">0.75×</option><option value="1">1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option></select></label>
            {source && <a href={source.url} target="_blank" rel="noreferrer" className="button button-ghost"><ExternalLink size={16} />外部打开</a>}
            <div className="player-subtitle-actions">
              {source?.platform === 'bilibili' && bilibiliMode !== 'embed' && (
                <button type="button" className="button button-secondary button-small" onClick={refreshBilibiliPlayback}>重新解析 B 站</button>
              )}
              {isNetdiskSource && (
                <button type="button" className="button button-secondary button-small" onClick={refreshNetdiskPlayback} disabled={netdiskLoading}>
                  {netdiskLoading ? '正在解析网盘…' : '重新解析网盘'}
                </button>
              )}
              <button type="button" className="button button-secondary button-small" onClick={() => setSubtitleDialog(true)}><Captions size={16} />识别夸克字幕</button>
            </div>
          </div>

          {isNetdiskSource && netdisk && (
            <div className="netdisk-file-bar">
              <label>
                <span>网盘文件</span>
                <select value={netdiskFid} onChange={(e) => changeNetdiskFile(e.target.value)} disabled={netdiskLoading || !netdisk.files.length}>
                  {netdisk.files.map((file) => (
                    <option key={file.fid} value={file.fid}>
                      {file.path ? `${file.path} / ` : ''}{file.name}{file.size ? `（${formatFileSize(file.size)}）` : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>播放方式</span>
                <select value={netdiskMode} onChange={(e) => changeNetdiskMode(e.target.value)} disabled={netdiskLoading}>
                  <option value="transcode">转码播放（推荐）</option>
                  <option value="download">{netdisk.originalDownloadOnly ? '获取原文件下载链接' : '下载直链（大文件兜底）'}</option>
                </select>
              </label>
              {netdisk.truncated && <span className="muted">部分目录未能完整读取，可先选择已列出的文件。</span>}
              {netdisk.playNotice && <span className="form-hint" role="status">{netdisk.playNotice}</span>}
              {!stream && netdisk.playError && <span className="netdisk-error-text">{netdisk.playError}</span>}
            </div>
          )}

          {source && source.platform !== 'direct' && !stream && !isNetdiskSource && (
            <form className="manual-progress" onSubmit={submitManualMinutes}>
              <span>手动记录进度</span>
              <input type="number" min="0" step="1" value={manualMinutes} onChange={(e) => setManualMinutes(e.target.value)} placeholder="分钟" aria-label="看到第几分钟" />
              <button className="button button-secondary button-small" type="submit">记录</button>
              <button className="button button-ghost button-small" type="button" onClick={() => saveManualProgress((episode.progress.positionSeconds || 0) + 60)}>+1 分钟</button>
              <button className="button button-ghost button-small" type="button" onClick={() => saveManualProgress((episode.progress.positionSeconds || 0) + 300)}>+5 分钟</button>
              <span className="muted">当前 {formatSeconds(episode.progress.positionSeconds || 0)}</span>
            </form>
          )}

          {subtitle && <p className="subtitle-support-note"><Captions size={15} />正在使用 {subtitle.groupName || subtitle.fileName || '未标注字幕组'} 的 {subtitle.format.toUpperCase()} 字幕。若时间轴不同，请在详情页切换适用版本；ASS 特效字幕请下载后使用本地播放器。</p>}
          {source && source.platform !== 'direct' && !stream && mode === 'embed' && embed && (
            <p className="subtitle-support-note">
              <Captions size={15} />站内内嵌播放无法叠加本站字幕。
              {subtitle && !subtitle.isEmbedded && subtitle.fileName && (
                <button className="button button-ghost button-small" onClick={() => downloadFile(`/subtitles/${subtitle.id}/download`, subtitle.fileName).catch((err) => toast(err.message, 'error'))}><Download size={14} />下载字幕</button>
              )}
            </p>
          )}
          {stream?.hdr && (
            <p className="subtitle-support-note">已选 HDR 片源。HDR 显示效果取决于浏览器、系统设置和屏幕。</p>
          )}
          {source?.platform === 'bilibili' && dashFailure && (
            <p className="subtitle-support-note">DASH 播放失败：{dashFailure}{stream?.streamType === 'mp4' ? '。已切换到 MP4 直链。' : embed ? '。已切换到官方内嵌播放器。' : ''}</p>
          )}
          {currentBilibiliCatalogue && (currentBilibiliCatalogue.error || currentBilibiliCatalogue.notice) && (
            <p className="subtitle-support-note" role="status">{[currentBilibiliCatalogue.error, currentBilibiliCatalogue.notice].filter(Boolean).join('。')}</p>
          )}
          {subtitleDialog && (
            <QuarkSubtitleDialog key={episodeId} episodeId={episodeId}
              source={source?.url.startsWith('https://pan.quark.cn/') ? source : null}
              onClose={() => setSubtitleDialog(false)} onAdded={useImportedSubtitle} />
          )}
          {source?.extractCode && <p className="subtitle-support-note">提取码：<code>{source.extractCode}</code>{source.archivePassword ? ` · 解压密码：${source.archivePassword}` : ''}</p>}
        </div>

        <aside className="player-aside">
          <section className="aside-card">
            <div className="section-heading"><div><h2>片源</h2><p>{data.sources.length} 个来源</p></div></div>
            <div className="player-source-list">
              {data.sources.map((item) => (
                <button key={item.id} className={`player-source-item ${String(item.id) === String(sourceId) ? 'active' : ''}`} onClick={() => changeSource(item.id)}>
                  <span className="source-platform-icon">{item.platform === 'direct' ? <CirclePlay size={17} /> : <Link2 size={17} />}</span>
                  <span><strong>{PLATFORM_LABELS[item.platform]} {item.quality && `· ${item.quality}`}</strong><small>{item.groupName || item.note || item.url}</small></span>
                  <SourceStatusBadge status={item.status} />
                </button>
              ))}
              {!data.sources.length && <p className="inline-empty">暂无片源</p>}
            </div>
          </section>
          <section className="aside-card">
            <div className="section-heading"><div><h2>分集</h2><p>切换后会保存当前进度</p></div></div>
            <div className="player-episode-list">
              {data.episodes.map((item) => (
                <Link key={item.id} to={`/watch/${item.id}`} className={item.id === episode.id ? 'active' : ''}>
                  <span>{item.episodeNumber != null ? `${item.episodeNumber}${episode.titleKind === 'variety' ? '期' : '集'}` : item.title || '正片'}</span>
                  {item.progress.status === 'watched' ? <CheckCircle2 size={15} /> : item.progress.status === 'watching' ? <Pause size={15} /> : <CirclePlay size={15} />}
                </Link>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
