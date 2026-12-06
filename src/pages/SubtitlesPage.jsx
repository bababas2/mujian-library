import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Captions, Download, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { api, downloadFile } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { PageHeading } from '../components/Forms.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Spinner from '../components/Spinner.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import { SubtitleModal } from '../components/ResourceModals.jsx';
import { FORMAT_LABELS, LANGUAGE_LABELS, VARIANT_LABELS } from '../lib/constants.js';
import { episodeFullLabel, formatDate } from '../lib/format.js';

export default function SubtitlesPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [subtitles, setSubtitles] = useState([]);
  const [groups, setGroups] = useState([]);
  const [options, setOptions] = useState({ episodes: [], versions: [] });
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState({ groupId: '', language: '', variant: '', format: '' });
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    Object.entries(filters).forEach(([key, value]) => { if (value) params.set(key, value); });
    try {
      const result = await api(`/subtitles?${params}`);
      setSubtitles(result.subtitles);
    } catch (err) { toast(err.message, 'error'); } finally { setLoading(false); }
  }, [q, filters, toast]);

  useEffect(() => { const timer = setTimeout(load, 250); return () => clearTimeout(timer); }, [load]);
  useEffect(() => {
    api('/library/groups').then((result) => setGroups(result.groups)).catch(() => {});
    api('/library/episode-options').then(setOptions).catch(() => {});
  }, []);

  function updateFilter(key, value) { setFilters((old) => ({ ...old, [key]: value })); }

  async function remove() {
    await api(`/subtitles/${deleteTarget.id}`, { method: 'DELETE', body: { confirm: true } });
    toast('字幕已删除');
    setDeleteTarget(null);
    load();
  }

  return (
    <div className="subtitles-page page-enter">
      <PageHeading eyebrow="SUBTITLE ARCHIVE" title="字幕库" description="按字幕组、语言和格式查找，并确认字幕对应的片源版本。" actions={<button className="button button-primary" onClick={() => { setEditing(null); setModalOpen(true); }}><Plus size={17} />添加字幕</button>} />
      <div className="library-toolbar">
        <form className="library-search" onSubmit={(e) => { e.preventDefault(); load(); }}><Search size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索作品、字幕组或文件名" /></form>
        <select className="select-compact" value={filters.groupId} onChange={(e) => updateFilter('groupId', e.target.value)} aria-label="字幕组"><option value="">全部字幕组</option>{groups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}</select>
        <select className="select-compact" value={filters.language} onChange={(e) => updateFilter('language', e.target.value)} aria-label="语言"><option value="">全部语言</option>{Object.entries(LANGUAGE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <select className="select-compact" value={filters.variant} onChange={(e) => updateFilter('variant', e.target.value)} aria-label="简繁"><option value="">简繁不限</option>{Object.entries(VARIANT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <select className="select-compact" value={filters.format} onChange={(e) => updateFilter('format', e.target.value)} aria-label="格式"><option value="">全部格式</option>{Object.entries(FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
      </div>
      {loading ? <Spinner /> : subtitles.length === 0 ? <EmptyState icon={Captions} title="没有找到字幕" description="可以上传字幕文件，也可以只记录内嵌字幕和字幕组信息。" action={<button className="button button-primary" onClick={() => setModalOpen(true)}><Plus size={16} />添加第一条字幕</button>} /> : (
        <div className="data-table-container">
          <table className="data-table">
            <thead><tr><th>作品 / 分集</th><th>字幕组 / 文件</th><th>语言</th><th>格式</th><th>版本</th><th>添加时间</th><th></th></tr></thead>
            <tbody>
              {subtitles.map((subtitle) => {
                const version = options.versions.find((item) => item.id === subtitle.versionId);
                return <tr key={subtitle.id}>
                  <td><Link className="table-title-link" to={`/titles/${subtitle.titleId}`}>{subtitle.titleName}</Link><small>{episodeFullLabel(subtitle, subtitle.titleKind)}</small></td>
                  <td><strong>{subtitle.groupName || '未标注字幕组'}</strong><small>{subtitle.isEmbedded ? '内嵌字幕' : subtitle.fileName}</small></td>
                  <td>{LANGUAGE_LABELS[subtitle.language]}<small>{VARIANT_LABELS[subtitle.variant]}</small></td>
                  <td><span className="format-tag">{FORMAT_LABELS[subtitle.format]}</span>{subtitle.isDefault && <small>默认</small>}</td>
                  <td>{version?.name || '未指定'}<small>{subtitle.note}</small></td>
                  <td>{formatDate(subtitle.createdAt)}</td>
                  <td><div className="table-actions">
                    {subtitle.hasFile && <button className="icon-button subtle" title="下载" onClick={() => downloadFile(`/subtitles/${subtitle.id}/download`, subtitle.fileName).catch((err) => toast(err.message, 'error'))}><Download size={16} /></button>}
                    <button className="icon-button subtle" title="编辑" onClick={() => { setEditing(subtitle); setModalOpen(true); }}><Pencil size={15} /></button>
                    {user.role === 'admin' && <button className="icon-button subtle danger-hover" title="删除" onClick={() => setDeleteTarget(subtitle)}><Trash2 size={15} /></button>}
                  </div></td>
                </tr>;
              })}
            </tbody>
          </table>
        </div>
      )}
      <SubtitleModal open={modalOpen} onClose={() => setModalOpen(false)} subtitle={editing} episodes={options.episodes} versions={options.versions} groups={groups} onSaved={load} />
      <ConfirmDialog open={Boolean(deleteTarget)} onClose={() => setDeleteTarget(null)} onConfirm={remove} title="删除字幕" message="将删除字幕记录及已上传的原文件，此操作无法撤销。" />
    </div>
  );
}
