import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, BookOpenText, Check, CheckCircle2, ChevronDown, Circle,
  CirclePlay, Download, ExternalLink, Heart,
  Pencil, Plus, Star, Trash2, Tv, Captions, Link2, X,
} from 'lucide-react';
import { api, downloadFile } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import Poster from '../components/Poster.jsx';
import CopyButton from '../components/CopyButton.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Spinner from '../components/Spinner.jsx';
import Modal from '../components/Modal.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import { Field, SectionHeading } from '../components/Forms.jsx';
import { SourceStatusBadge, WatchStatusBadge } from '../components/StatusBadge.jsx';
import {
  BatchEpisodeModal, EpisodeModal, SourceModal, SubtitleModal, VersionModal,
} from '../components/ResourceModals.jsx';
import {
  AIRING_LABELS, FORMAT_LABELS, KIND_LABELS, LANGUAGE_LABELS,
  PLATFORM_LABELS, SOURCE_STATUS, TITLE_STATUS_OPTIONS, VARIANT_LABELS,
} from '../lib/constants.js';
import {
  episodeFullLabel, episodeNumberLabel, formatDate, formatRelative, formatSeconds,
} from '../lib/format.js';

export default function TitleDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { toast } = useToast();
  const [data, setData] = useState(null);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeEpisodeId, setActiveEpisodeId] = useState(null);
  const [episodeFilter, setEpisodeFilter] = useState('all');
  const [personalOpen, setPersonalOpen] = useState(false);
  const [episodeModal, setEpisodeModal] = useState({ open: false, episode: null });
  const [batchOpen, setBatchOpen] = useState(false);
  const [sourceModal, setSourceModal] = useState({ open: false, source: null, episode: null });
  const [subtitleModal, setSubtitleModal] = useState({ open: false, subtitle: null, episode: null });
  const [versionModal, setVersionModal] = useState({ open: false, episode: null, version: null });
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [personal, setPersonal] = useState({});

  const load = useCallback(async () => {
    try {
      const result = await api(`/titles/${id}`);
      setData(result);
      setPersonal(result.title.personal);
      setActiveEpisodeId((current) => current && result.episodes.some((episode) => episode.id === current)
        ? current
        : result.episodes.find((episode) => episode.progress.status !== 'watched')?.id || result.episodes[0]?.id || null);
      setError('');
    } catch (err) { setError(err.message); } finally { setLoading(false); }
  }, [id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api('/library/groups').then((result) => setGroups(result.groups)).catch(() => {}); }, []);

  const episode = data?.episodes.find((item) => item.id === activeEpisodeId);
  const episodeSources = useMemo(() => data?.sources.filter((source) => source.episodeId === activeEpisodeId) || [], [data, activeEpisodeId]);
  const episodeSubtitles = useMemo(() => data?.subtitles.filter((subtitle) => subtitle.episodeId === activeEpisodeId) || [], [data, activeEpisodeId]);
  const episodeVersions = useMemo(() => data?.versions.filter((version) => version.episodeId === activeEpisodeId) || [], [data, activeEpisodeId]);

  async function updatePersonal(patch) {
    const next = { ...personal, ...patch };
    setPersonal(next);
    try {
      const result = await api(`/titles/${id}/personal`, { method: 'PUT', body: next });
      setData((old) => ({ ...old, title: result.title }));
      toast('个人状态已保存');
    } catch (err) {
      toast(err.message, 'error');
      load();
    }
  }

  async function updateProgress(episodeId, body) {
    try {
      const result = await api(`/progress/episodes/${episodeId}`, { method: 'PUT', body });
      setData((old) => ({ ...old, episodes: old.episodes.map((item) => item.id === episodeId ? result.episode : item) }));
      toast(result.episode.progress.status === 'watched' ? '已标记为看过' : '观看状态已更新');
      if (body.status === 'watched') load();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function quickSourceStatus(source, status) {
    try {
      const result = await api(`/sources/${source.id}`, { method: 'PATCH', body: { status } });
      setData((old) => ({ ...old, sources: old.sources.map((item) => item.id === source.id ? result.source : item) }));
      toast(`已标记为${status === 'dead' ? '失效' : status === 'valid' ? '可用' : '待确认'}`);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    const { type, item } = deleteTarget;
    const endpoints = {
      title: `/titles/${item.id}`,
      episode: `/titles/episodes/${item.id}`,
      source: `/sources/${item.id}`,
      subtitle: `/subtitles/${item.id}`,
      version: `/titles/versions/${item.id}`,
    };
    await api(endpoints[type], { method: 'DELETE', body: { confirm: true } });
    toast('已删除');
    setDeleteTarget(null);
    if (type === 'title') navigate('/library');
    else await load();
  }

  async function openDeleteTarget(type, item) {
    const target = { type, item, counts: null };
    setDeleteTarget(target);
    const preflightPaths = {
      title: `/titles/${item.id}`,
      episode: `/titles/episodes/${item.id}`,
      version: `/titles/versions/${item.id}`,
    };
    if (!preflightPaths[type]) return;
    try {
      await api(preflightPaths[type], { method: 'DELETE', body: { confirm: false } });
    } catch (err) {
      if (err.status === 409 && err.details) {
        setDeleteTarget((current) => current?.type === type && current.item.id === item.id
          ? { ...current, counts: err.details }
          : current);
      }
    }
  }

  function handleSaved(saved) {
    if (saved.titleId && data) {
      load();
      return;
    }
    load();
  }

  if (loading) return <Spinner label="正在打开片库档案…" />;
  if (error || !data) return <EmptyState title="无法打开作品" description={error} action={<Link to="/library" className="button button-secondary">返回片库</Link>} />;

  const { title, episodes, sources, subtitles, versions } = data;
  const filteredEpisodes = episodes.filter((item) => {
    if (episodeFilter === 'unwatched') return item.progress.status !== 'watched';
    if (episodeFilter === 'watched') return item.progress.status === 'watched';
    return true;
  });
  const progressPercent = title.episodeCount ? Math.round(title.watchedCount / title.episodeCount * 100) : 0;

  return (
    <div className="title-detail-page page-enter">
      <button className="back-link" onClick={() => navigate(-1)}><ArrowLeft size={16} />返回</button>
      <section className="title-hero">
        <Poster title={title} src={title.posterUrl} link={false} size="large" />
        <div className="title-hero-info">
          <div className="title-badges"><span className="badge badge-lime">{KIND_LABELS[title.kind]}</span><span className="badge badge-neutral">{AIRING_LABELS[title.airingStatus]}</span>{title.year && <span className="badge badge-neutral">{title.year}</span>}</div>
          <h1>{title.name}</h1>
          {title.originalName && <p className="original-name">{title.originalName}</p>}
          <p className="title-facts">{[title.region, title.language, title.genres.join(' / ')].filter(Boolean).join(' · ') || '尚未补充地区、语言和类型'}</p>
          <p className="title-overview">{title.overview || '还没有作品简介。点击编辑，补充一些背景或观看提示。'}</p>
          {title.tags.length > 0 && <div className="tag-list">{title.tags.map((tag) => <Link key={tag} to={`/library?tag=${encodeURIComponent(tag)}`} className="tag">{tag}</Link>)}</div>}
          <div className="title-personal-row">
            <WatchStatusBadge status={personal.watchStatus} />
            <button className={`icon-text-button ${personal.isFavorite ? 'is-favorite' : ''}`} onClick={() => updatePersonal({ isFavorite: !personal.isFavorite })}>
              <Heart size={17} fill={personal.isFavorite ? 'currentColor' : 'none'} />{personal.isFavorite ? '已收藏' : '收藏'}
            </button>
            <button className="icon-text-button" onClick={() => setPersonalOpen(true)}><Star size={17} />{personal.rating ? `${personal.rating}/10` : '评分与笔记'}</button>
            <button className="icon-text-button" onClick={() => updatePersonal({ watchStatus: personal.watchStatus === 'completed' ? 'watching' : 'completed' })}>
              <CheckCircle2 size={17} />{personal.watchStatus === 'completed' ? '取消看完' : '标记看完'}
            </button>
          </div>
        </div>
        <div className="title-hero-actions">
          <Link to={`/titles/${title.id}/edit`} className="button button-secondary"><Pencil size={16} />编辑资料</Link>
          {user.role === 'admin' && <button className="icon-button danger-hover" title="删除作品" onClick={() => openDeleteTarget('title', title)}><Trash2 size={17} /></button>}
          <div className="title-completion"><strong>{title.watchedCount}<span> / {title.episodeCount}</span></strong><small>集已看 · {progressPercent}%</small><div className="progress-track"><span style={{ width: `${progressPercent}%` }} /></div></div>
        </div>
      </section>

      <div className="detail-layout">
        <section className="detail-main">
          <div className="episode-section">
            <SectionHeading
              title="分集 / 期数"
              description={title.kind === 'variety' ? '按期号或播出日期整理' : '点击一集，查看对应片源与字幕'}
              action={<div className="button-row"><button className="button button-ghost button-small" onClick={() => setBatchOpen(true)}>批量创建</button><button className="button button-secondary button-small" onClick={() => setEpisodeModal({ open: true, episode: null })}><Plus size={15} />添加分集</button></div>}
            />
            {episodes.length > 0 && <div className="episode-filter-row">
              <div className="segmented-control">
                <button className={episodeFilter === 'all' ? 'active' : ''} onClick={() => setEpisodeFilter('all')}>全部 {episodes.length}</button>
                <button className={episodeFilter === 'unwatched' ? 'active' : ''} onClick={() => setEpisodeFilter('unwatched')}>未看 {episodes.filter((item) => item.progress.status !== 'watched').length}</button>
                <button className={episodeFilter === 'watched' ? 'active' : ''} onClick={() => setEpisodeFilter('watched')}>已看 {episodes.filter((item) => item.progress.status === 'watched').length}</button>
              </div>
            </div>}
            {episodes.length === 0 ? <EmptyState compact icon={Tv} title="还没有分集" description="先添加第一集，或一次批量创建连续集数。" action={<button className="button button-primary button-small" onClick={() => setEpisodeModal({ open: true, episode: null })}><Plus size={15} />添加分集</button>} /> : (
              <div className="episode-list">
                {filteredEpisodes.map((item) => (
                  <div key={item.id} className={`episode-row ${activeEpisodeId === item.id ? 'selected' : ''}`}>
                    <button className="episode-main-button" onClick={() => setActiveEpisodeId(item.id)}>
                      <span className={`episode-check ${item.progress.status}`} onClick={(event) => {
                        event.stopPropagation();
                        updateProgress(item.id, { status: item.progress.status === 'watched' ? 'unwatched' : 'watched', manuallyCompleted: true });
                      }} title={item.progress.status === 'watched' ? '标为未看' : '标为已看'}>
                        {item.progress.status === 'watched' ? <Check size={15} /> : item.progress.status === 'watching' ? <span className="watching-dot" /> : <Circle size={15} />}
                      </span>
                      <span className="episode-number">{episodeNumberLabel(item, title.kind)}</span>
                      <span className="episode-name"><strong>{item.title || episodeFullLabel(item, title.kind)}</strong><small>{[item.airDate && formatDate(item.airDate), item.duration ? `${item.duration} 分钟` : '', item.progress.positionSeconds > 0 && item.progress.status === 'watching' ? `看到 ${formatSeconds(item.progress.positionSeconds)}` : ''].filter(Boolean).join(' · ') || '暂无播出信息'}</small></span>
                    </button>
                    <span className="episode-counts">{sources.filter((source) => source.episodeId === item.id).length ? `${sources.filter((source) => source.episodeId === item.id).length} 源` : ''}{subtitles.filter((subtitle) => subtitle.episodeId === item.id).length ? ` · ${subtitles.filter((subtitle) => subtitle.episodeId === item.id).length} 字幕` : ''}</span>
                    {item.progress.lastSourceId && sources.some((source) => source.id === item.progress.lastSourceId && source.platform !== 'netdisk') && <Link to={`/watch/${item.id}?source=${item.progress.lastSourceId}`} className="icon-button" title="继续播放"><CirclePlay size={18} /></Link>}
                    <button className="icon-button subtle" onClick={() => setEpisodeModal({ open: true, episode: item })} title="编辑分集"><Pencil size={15} /></button>
                    {user.role === 'admin' && <button className="icon-button subtle danger-hover" onClick={() => openDeleteTarget('episode', item)} title="删除分集"><Trash2 size={15} /></button>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {episode && (
            <div className="resource-workspace">
              <div className="resource-heading">
                <div><p className="eyebrow">NOW SELECTED</p><h2>{episodeFullLabel(episode, title.kind)}</h2></div>
                <div className="button-row">
                  <button className="button button-ghost button-small" onClick={() => setVersionModal({ open: true, episode, version: null })}>+ 版本</button>
                  <button className="button button-secondary button-small" onClick={() => setSourceModal({ open: true, source: null, episode })}><Link2 size={15} />添加片源</button>
                  <button className="button button-secondary button-small" onClick={() => setSubtitleModal({ open: true, subtitle: null, episode })}><Captions size={15} />添加字幕</button>
                </div>
              </div>

              <section className="resource-section">
                <SectionHeading title="播放来源" description="直链、B站和微博等来源可站内观看；网盘与失效来源请打开原平台" />
                {episodeSources.length === 0 ? <p className="inline-empty">这一集还没有片源。添加微博、B站、网盘或直链吧。</p> : (
                  <div className="source-list">
                    {episodeSources.map((source) => (
                      <article className="source-card" key={source.id}>
                        <div className="source-platform-icon">{source.platform === 'netdisk' ? <BookOpenText size={19} /> : source.platform === 'direct' ? <CirclePlay size={19} /> : <ExternalLink size={19} />}</div>
                        <div className="source-main">
                          <div className="source-title-line"><strong>{PLATFORM_LABELS[source.platform]}</strong>{source.quality && <span className="subtle-meta">{source.quality}</span>}{source.groupName && <span className="subtle-meta">{source.groupName}</span>}<SourceStatusBadge status={source.status} /></div>
                          <a href={source.url} target="_blank" rel="noreferrer" className="source-url">{source.url}</a>
                          {(source.extractCode || source.archivePassword) && <div className="access-codes">
                            {source.extractCode && <span>提取码 <code>{source.extractCode}</code><CopyButton value={source.extractCode} label="" className="icon-button tiny" message="提取码已复制" /></span>}
                            {source.archivePassword && <span>解压密码 <code>{source.archivePassword}</code><CopyButton value={source.archivePassword} label="" className="icon-button tiny" message="解压密码已复制" /></span>}
                          </div>}
                          {source.note && <p className="source-note">{source.note}</p>}
                          <p className="source-checked">{source.lastCheckedAt ? `检查于 ${formatRelative(source.lastCheckedAt)}` : '尚未记录检查时间'}</p>
                        </div>
                        <div className="source-actions">
                          {source.platform === 'direct' && <Link to={`/watch/${episode.id}?source=${source.id}`} className="button button-primary button-small"><CirclePlay size={15} />站内播放</Link>}
                          {source.platform !== 'direct' && source.platform !== 'netdisk' && <Link to={`/watch/${episode.id}?source=${source.id}`} className="button button-primary button-small"><CirclePlay size={15} />站内观看</Link>}
                          <a href={source.url} target="_blank" rel="noreferrer" className="button button-secondary button-small">打开<ExternalLink size={14} /></a>
                          <CopyButton value={source.url} label="复制链接" className="button button-ghost button-small" />
                          <select className="status-select" value={source.status} onChange={(e) => quickSourceStatus(source, e.target.value)} aria-label="来源状态">
                            {Object.entries(SOURCE_STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}
                          </select>
                          <div className="more-actions">
                            <button className="icon-button subtle" title="编辑来源" onClick={() => setSourceModal({ open: true, source, episode })}><Pencil size={15} /></button>
                            {user.role === 'admin' && <button className="icon-button subtle danger-hover" title="删除来源" onClick={() => openDeleteTarget('source', source)}><Trash2 size={15} /></button>}
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <section className="resource-section">
                <SectionHeading title="字幕与翻译版本" description="同一集可保存多个字幕组、语言和适用版本" />
                {episodeSubtitles.length === 0 ? <p className="inline-empty">还没有字幕记录。可以上传字幕文件，或只记录内嵌字幕信息。</p> : (
                  <div className="subtitle-table-wrap">
                    <table className="data-table subtitle-table">
                      <thead><tr><th>字幕组 / 文件</th><th>语言</th><th>适用版本</th><th>格式</th><th>备注</th><th></th></tr></thead>
                      <tbody>
                        {episodeSubtitles.map((subtitle) => (
                          <tr key={subtitle.id}>
                            <td><div className="subtitle-name"><Captions size={17} /><div><strong>{subtitle.groupName || '未标注字幕组'}{subtitle.isDefault && <span className="default-tag">默认</span>}</strong><span>{subtitle.isEmbedded ? '内嵌字幕 · 无文件' : subtitle.fileName}</span></div></div></td>
                            <td>{LANGUAGE_LABELS[subtitle.language]}<small>{VARIANT_LABELS[subtitle.variant]}</small></td>
                            <td>{versions.find((version) => version.id === subtitle.versionId)?.name || '未指定'}</td>
                            <td><span className="format-tag">{FORMAT_LABELS[subtitle.format] || subtitle.format.toUpperCase()}</span></td>
                            <td className="note-cell">{subtitle.note || '—'}</td>
                            <td><div className="table-actions">
                              {subtitle.hasFile && <button className="icon-button subtle" title="下载字幕" onClick={() => downloadFile(`/subtitles/${subtitle.id}/download`, subtitle.fileName).then(() => toast('字幕下载已开始')).catch((err) => toast(err.message, 'error'))}><Download size={16} /></button>}
                              <button className="icon-button subtle" title="编辑字幕" onClick={() => setSubtitleModal({ open: true, subtitle, episode })}><Pencil size={15} /></button>
                              {user.role === 'admin' && <button className="icon-button subtle danger-hover" title="删除字幕" onClick={() => openDeleteTarget('subtitle', subtitle)}><Trash2 size={15} /></button>}
                            </div></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="resource-section versions-section">
                <SectionHeading title="片源版本" description="区分压制、清晰度和字幕时间轴" action={<button className="text-link" onClick={() => setVersionModal({ open: true, episode, version: null })}>添加版本<Plus size={14} /></button>} />
                <div className="version-chips">
                  {episodeVersions.map((version) => (
                    <div className="version-chip" key={version.id}>
                      <span><strong>{version.name}</strong>{version.quality && <small>{version.quality}</small>}</span>
                      <button onClick={() => setVersionModal({ open: true, episode, version })} title="编辑版本"><Pencil size={13} /></button>
                      {user.role === 'admin' && <button onClick={() => openDeleteTarget('version', version)} title="删除版本"><X size={13} /></button>}
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </section>

        <aside className="detail-aside">
          <section className="aside-card">
            <SectionHeading title="我的观看" />
            <label className="field"><span className="field-label">观看状态</span><select value={personal.watchStatus} onChange={(e) => updatePersonal({ watchStatus: e.target.value })}>{TITLE_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            <div className="aside-progress">
              <div className="progress-ring" style={{ '--progress': `${progressPercent * 3.6}deg` }}><span>{progressPercent}%</span></div>
              <p><strong>{title.watchedCount} / {title.episodeCount}</strong> 集已看</p>
            </div>
            {episode && <button className="button button-secondary button-full" onClick={() => updateProgress(episode.id, { status: episode.progress.status === 'watched' ? 'unwatched' : 'watched', manuallyCompleted: true })}>
              {episode.progress.status === 'watched' ? <><Circle size={16} />将当前集标为未看</> : <><CheckCircle2 size={16} />将当前集标为已看</>}
            </button>}
            <button className="text-link aside-link" onClick={() => setPersonalOpen(true)}><Star size={15} />我的评分与私人笔记<ChevronDown size={14} /></button>
          </section>
          <section className="aside-card">
            <SectionHeading title="作品信息" />
            <dl className="metadata-list">
              <div><dt>类型</dt><dd>{KIND_LABELS[title.kind]}</dd></div>
              <div><dt>年份</dt><dd>{title.year || '—'}</dd></div>
              <div><dt>地区</dt><dd>{title.region || '—'}</dd></div>
              <div><dt>语言</dt><dd>{title.language || '—'}</dd></div>
              <div><dt>加入时间</dt><dd>{formatDate(title.createdAt)}</dd></div>
              <div><dt>最近更新</dt><dd>{formatRelative(title.updatedAt)}</dd></div>
            </dl>
          </section>
          {title.privateNote && <section className="aside-card private-note-card"><p className="eyebrow">PRIVATE NOTE</p><p>{title.privateNote}</p></section>}
        </aside>
      </div>

      <Modal open={personalOpen} onClose={() => setPersonalOpen(false)} title="评分与私人笔记" description="仅你自己可见，不会与其他成员共享。" footer={<button className="button button-primary" onClick={() => setPersonalOpen(false)}>完成</button>}>
        <div className="form-grid">
          <Field label="我的评分" hint="1–10 分，留空表示未评分"><input type="number" min="1" max="10" value={personal.rating || ''} onChange={(e) => setPersonal({ ...personal, rating: e.target.value })} onBlur={() => updatePersonal({ rating: personal.rating })} placeholder="例如 9" /></Field>
          <Field label="私人笔记"><textarea rows="7" value={personal.privateNote || ''} onChange={(e) => setPersonal({ ...personal, privateNote: e.target.value })} onBlur={() => updatePersonal({ privateNote: personal.privateNote })} placeholder="观看提醒、喜欢的片段、与朋友讨论的话题…" /></Field>
          <p className="form-hint">修改后失焦自动保存。</p>
        </div>
      </Modal>

      <EpisodeModal open={episodeModal.open} episode={episodeModal.episode} titleId={title.id} onClose={() => setEpisodeModal({ open: false, episode: null })} onSaved={handleSaved} />
      <BatchEpisodeModal open={batchOpen} titleId={title.id} onClose={() => setBatchOpen(false)} onSaved={handleSaved} />
      <SourceModal open={sourceModal.open} source={sourceModal.source} episode={sourceModal.episode} episodes={episodes} versions={versions} groups={groups} onClose={() => setSourceModal({ open: false, source: null, episode: null })} onSaved={handleSaved} />
      <SubtitleModal open={subtitleModal.open} subtitle={subtitleModal.subtitle} episode={subtitleModal.episode} episodes={episodes} versions={versions} groups={groups} onClose={() => setSubtitleModal({ open: false, subtitle: null, episode: null })} onSaved={handleSaved} />
      <VersionModal open={versionModal.open} episode={versionModal.episode} version={versionModal.version} onClose={() => setVersionModal({ open: false, episode: null, version: null })} onSaved={handleSaved} />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        title={`删除${deleteTarget?.type === 'title' ? '作品' : deleteTarget?.type === 'episode' ? '分集' : deleteTarget?.type === 'source' ? '片源' : deleteTarget?.type === 'subtitle' ? '字幕' : '版本'}`}
        message={deleteTarget?.type === 'title' ? `确定删除《${title.name}》吗？其所有分集、来源、字幕关联和成员观看记录都会一并删除，且无法撤销。` : deleteTarget?.type === 'episode' ? '确定删除这一分集吗？其来源、字幕关联和所有成员的观看记录都会一并删除。' : deleteTarget?.type === 'subtitle' ? '确定删除这条字幕及其已上传文件吗？此操作无法撤销。' : deleteTarget?.type === 'version' ? '确定删除这个版本吗？来源和字幕会保留，但将变为“未指定版本”。' : '确定删除这个播放来源吗？'}
        confirmText="确认永久删除"
        details={deleteTarget?.counts && (deleteTarget.counts.episodes != null || deleteTarget.counts.sources != null || deleteTarget.counts.subtitles != null) ? (
          <div className="delete-counts">
            {deleteTarget.counts.episodes != null && <span>{deleteTarget.counts.episodes} 个分集</span>}
            {deleteTarget.counts.sources != null && <span>{deleteTarget.counts.sources} 条片源</span>}
            {deleteTarget.counts.subtitles != null && <span>{deleteTarget.counts.subtitles} 条字幕</span>}
            <small>关联的个人进度也会删除；版本删除仅解除来源和字幕的版本关联。</small>
          </div>
        ) : null}
      />
    </div>
  );
}
