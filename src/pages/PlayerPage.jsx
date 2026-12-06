import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Captions, CheckCircle2, CirclePlay, ExternalLink,
  Link2, Pause, Unlink2,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { useToast } from '../context/ToastContext.jsx';
import Spinner from '../components/Spinner.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { SourceStatusBadge } from '../components/StatusBadge.jsx';
import { episodeFullLabel, formatSeconds } from '../lib/format.js';
import { PLATFORM_LABELS } from '../lib/constants.js';

export default function PlayerPage() {
  const { episodeId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { toast } = useToast();
  const videoRef = useRef(null);
  const lastSaved = useRef(0);
  const playbackRef = useRef(null);
  const previousEpisodeId = useRef(episodeId);
  const [data, setData] = useState(null);
  const [episode, setEpisode] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sourceId, setSourceId] = useState(searchParams.get('source') || '');
  const [subtitleId, setSubtitleId] = useState('');
  const [speed, setSpeed] = useState(1);
  const [saving, setSaving] = useState(false);
  const [playerError, setPlayerError] = useState('');
  const resumedRef = useRef(false);

  const rememberPosition = useCallback(() => {
    const video = videoRef.current;
    const current = playbackRef.current;
    if (!video || !current) return;
    if (Number.isFinite(video.currentTime)) current.position = video.currentTime;
    if (Number.isFinite(video.duration)) current.duration = video.duration;
  }, []);

  const flushProgress = useCallback(() => {
    const current = playbackRef.current;
    if (!current?.episode || !current.source || current.source.platform !== 'direct') return;
    if (!Number.isFinite(current.position) || current.position <= 0) return;
    const payload = JSON.stringify({
      positionSeconds: current.position,
      durationSeconds: current.duration || 0,
      status: current.episode.progress.status === 'watched' ? 'watched' : 'watching',
      lastSourceId: current.source.id,
      lastSubtitleId: current.subtitle?.id || null,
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
        || result.sources.find((source) => source.id === result.episode.progress.lastSourceId && source.platform === 'direct')
        || direct[0] || result.sources[0];
      if (preferred) setSourceId(String(preferred.id));
      const defaultSubtitle = result.subtitles.find((sub) => sub.id === result.episode.progress.lastSubtitleId)
        || result.subtitles.find((sub) => sub.isDefault && sub.hasFile && ['srt', 'vtt'].includes(sub.format))
        || result.subtitles.find((sub) => sub.hasFile && ['srt', 'vtt'].includes(sub.format));
      if (defaultSubtitle) setSubtitleId(String(defaultSubtitle.id));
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

  const source = data?.sources.find((item) => String(item.id) === String(sourceId));
  const playableSubtitles = data?.subtitles.filter((item) => item.hasFile && ['srt', 'vtt'].includes(item.format)) || [];
  const subtitle = data?.subtitles.find((item) => String(item.id) === String(subtitleId));

  useEffect(() => {
    playbackRef.current = { ...playbackRef.current, episode, source, subtitle };
  }, [episode, source, subtitle]);

  const saveProgress = useCallback(async (final = false) => {
    const video = videoRef.current;
    const current = playbackRef.current;
    if (!video || !current?.episode || !current.source || current.source.platform !== 'direct') return;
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
        },
      });
      setEpisode((old) => old?.id === result.episode.id ? result.episode : old);
    } catch (err) {
      if (final) toast(`进度保存失败：${err.message}`, 'error');
    } finally { setSaving(false); }
  }, [toast]);

  useEffect(() => {
    resumedRef.current = false;
    setPlayerError('');
  }, [sourceId]);

  function changeSource(nextSourceId) {
    if (String(nextSourceId) === String(sourceId)) return;
    rememberPosition();
    flushProgress();
    lastSaved.current = 0;
    setSourceId(String(nextSourceId));
  }

  function onLoadedMetadata() {
    const video = videoRef.current;
    if (!video || resumedRef.current || !episode) return;
    resumedRef.current = true;
    const position = episode.progress.positionSeconds;
    if (position > 5 && (!episode.progress.durationSeconds || position < episode.progress.durationSeconds * 0.95)) {
      video.currentTime = position;
      toast(`已从 ${formatSeconds(position)} 继续`);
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

  function changeSpeed(value) {
    const rate = Number(value);
    setSpeed(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
  }

  if (loading) return <Spinner label="正在准备播放器…" />;
  if (error || !data) return <EmptyState title="无法播放这一集" description={error} action={<Link to="/" className="button button-secondary">返回首页</Link>} />;

  return (
    <div className="player-page page-enter">
      <div className="player-topline">
        <button className="back-link" onClick={() => navigate(`/titles/${episode.titleId}`)}><ArrowLeft size={16} />返回作品详情</button>
        <span className={`save-indicator ${saving ? 'saving' : ''}`}><i />{saving ? '保存进度中…' : '进度自动保存'}</span>
      </div>
      <div className="player-layout">
        <div className="player-main">
          <div className="video-shell">
            {source?.platform === 'direct' ? (
              <video
                key={source.id}
                ref={videoRef}
                src={source.url}
                controls
                playsInline
                onLoadedMetadata={onLoadedMetadata}
                onTimeUpdate={onTimeUpdate}
                onPause={() => { rememberPosition(); saveProgress(true); }}
                onEnded={markWatched}
                onError={() => setPlayerError('无法加载这个直链。可能是地址失效、跨域限制、需要登录，或视频编码不受浏览器支持。请尝试其他来源或在外部播放器中打开。')}
              >
                {subtitle && <track key={subtitle.id} kind="subtitles" src={`/api/subtitles/${subtitle.id}/vtt`} srcLang={subtitle.language} label={`${subtitle.groupName || '字幕'} ${subtitle.variant === 'traditional' ? '繁体' : ''}`} default />}
                你的浏览器不支持 HTML5 视频播放。
              </video>
            ) : (
              <div className="external-player-placeholder">
                <span className="external-player-icon"><ExternalLink size={34} /></span>
                <h2>{source ? `前往${PLATFORM_LABELS[source.platform]}观看` : '这一集还没有可用片源'}</h2>
                <p>微博、B站和网盘链接需要在原平台或外部播放器中打开，本站无法读取那里的真实播放进度。</p>
                {source && <a href={source.url} target="_blank" rel="noreferrer" className="button button-primary button-large">打开原平台<ExternalLink size={18} /></a>}
                {!source && <Link to={`/titles/${episode.titleId}`} className="button button-primary">去添加片源</Link>}
              </div>
            )}
            {playerError && <div className="player-error"><Unlink2 size={18} /><p>{playerError}</p><a href={source.url} target="_blank" rel="noreferrer" className="button button-secondary button-small">外部打开</a><button className="icon-button subtle" onClick={() => setPlayerError('')}>×</button></div>}
          </div>

          <div className="player-title-block">
            <div><p className="eyebrow">{episode.titleName}</p><h1>{episodeFullLabel(episode, episode.titleKind)}</h1>{episode.airDate && <p className="muted">播出日期 {episode.airDate}</p>}</div>
            <button className="button button-secondary" onClick={markWatched}><CheckCircle2 size={17} />标记已看</button>
          </div>

          <div className="player-controls-panel">
            <label><span>片源</span><select value={sourceId} onChange={(e) => changeSource(e.target.value)}>{data.sources.map((item) => <option key={item.id} value={item.id}>{PLATFORM_LABELS[item.platform]} · {item.quality || item.groupName || `来源 #${item.id}`}</option>)}</select></label>
            <label><span>字幕</span><select value={subtitleId} onChange={(e) => setSubtitleId(e.target.value)} disabled={!playableSubtitles.length}><option value="">不加载字幕</option>{playableSubtitles.map((item) => <option key={item.id} value={item.id}>{item.groupName || '字幕'} · {item.variant === 'traditional' ? '繁体' : '简体'} · {item.format.toUpperCase()}</option>)}</select></label>
            <label><span>倍速</span><select value={speed} onChange={(e) => changeSpeed(e.target.value)}><option value="0.75">0.75×</option><option value="1">1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option><option value="2">2×</option></select></label>
            {source && <a href={source.url} target="_blank" rel="noreferrer" className="button button-ghost"><ExternalLink size={16} />外部打开</a>}
          </div>
          {subtitle && <p className="subtitle-support-note"><Captions size={15} />正在使用 {subtitle.groupName || '未标注字幕组'} 的 {subtitle.format.toUpperCase()} 字幕。若时间轴不同，请在详情页切换适用版本；ASS 特效字幕请下载后使用本地播放器。</p>}
          {source?.extractCode && <p className="subtitle-support-note">提取码：<code>{source.extractCode}</code>{source.archivePassword ? ` · 解压密码：${source.archivePassword}` : ''}</p>}
        </div>

        <aside className="player-aside">
          <section className="aside-card">
            <div className="section-heading"><div><h2>本集来源</h2><p>{data.sources.length} 个记录</p></div></div>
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
