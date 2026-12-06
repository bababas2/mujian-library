import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Copy, ExternalLink, Pencil, Plus, Search, Unlink2 } from 'lucide-react';
import { api, copyText } from '../lib/api.js';
import { useToast } from '../context/ToastContext.jsx';
import { PageHeading } from '../components/Forms.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Spinner from '../components/Spinner.jsx';
import { SourceStatusBadge } from '../components/StatusBadge.jsx';
import { SourceModal } from '../components/ResourceModals.jsx';
import { PLATFORM_LABELS } from '../lib/constants.js';
import { episodeFullLabel, formatRelative } from '../lib/format.js';

export default function SourcesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const status = searchParams.get('status') || 'all';
  const { toast } = useToast();
  const [sources, setSources] = useState([]);
  const [options, setOptions] = useState({ episodes: [], versions: [] });
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ status });
      if (q) params.set('q', q);
      const result = await api(`/sources?${params}`);
      setSources(result.sources);
    } catch (err) { toast(err.message, 'error'); } finally { setLoading(false); }
  }, [status, q, toast]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api('/library/episode-options').then(setOptions).catch(() => {});
    api('/library/groups').then((result) => setGroups(result.groups)).catch(() => {});
  }, []);

  async function setStatus(source, nextStatus) {
    try {
      const result = await api(`/sources/${source.id}`, { method: 'PATCH', body: { status: nextStatus } });
      setSources((old) => old.map((item) => item.id === source.id ? result.source : item));
      toast(nextStatus === 'valid' ? '已标记为可用' : nextStatus === 'review' ? '已标记为待确认' : '状态已更新');
      if (status !== nextStatus && status !== 'all') load();
    } catch (err) { toast(err.message, 'error'); }
  }

  return (
    <div className="sources-page page-enter">
      <PageHeading eyebrow="SOURCE HEALTH" title="片源状态" description="集中处理失效和待确认链接；修改状态时会自动记录检查时间。" actions={<Link to="/library" className="button button-primary"><Plus size={17} />从作品中添加片源</Link>} />
      <div className="status-tabs">
        {[['dead', '已失效'], ['review', '待确认'], ['unknown', '未检查'], ['valid', '可用'], ['all', '全部']].map(([value, label]) => (
          <button key={value} className={status === value ? 'active' : ''} onClick={() => {
            const next = new URLSearchParams(searchParams);
            next.set('status', value);
            setSearchParams(next);
          }}>{label}</button>
        ))}
      </div>
      <div className="library-toolbar">
        <form className="library-search" onSubmit={(e) => { e.preventDefault(); load(); }}><Search size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索作品、发布者或备注" /></form>
      </div>
      {loading ? <Spinner /> : sources.length === 0 ? <EmptyState icon={Unlink2} title={status === 'dead' ? '没有失效来源' : '这个状态下暂无来源'} description="也可以切换到其他状态查看，或进入作品详情添加备用链接。" /> : (
        <div className="source-health-list">
          {sources.map((source) => (
            <article key={source.id} className="health-source-card">
              <div className="health-source-main">
                <div className="health-source-title">
                  <Link to={`/titles/${source.titleId}`}>{source.titleName}</Link>
                  <span>{episodeFullLabel(source, source.titleKind)}</span>
                  <SourceStatusBadge status={source.status} />
                </div>
                <div className="health-url"><span className="platform-tag">{PLATFORM_LABELS[source.platform]}</span><a href={source.url} target="_blank" rel="noreferrer">{source.url}<ExternalLink size={13} /></a></div>
                <div className="health-meta">{source.groupName && <span>{source.groupName}</span>}{source.quality && <span>{source.quality}</span>}{source.extractCode && <span>提取码 <code>{source.extractCode}</code></span>}<span>检查于 {formatRelative(source.lastCheckedAt)}</span>{source.note && <p>{source.note}</p>}</div>
              </div>
              <div className="health-actions">
                <a href={source.url} target="_blank" rel="noreferrer" className="button button-secondary button-small"><ExternalLink size={15} />打开检查</a>
                <button className="button button-ghost button-small" onClick={async () => { if (await copyText(source.url)) toast('链接已复制'); }}><Copy size={15} />复制</button>
                {source.status !== 'valid' && <button className="button button-ghost button-small" onClick={() => setStatus(source, 'valid')}><CheckCircle2 size={15} />标记可用</button>}
                {source.status !== 'review' && <button className="button button-ghost button-small" onClick={() => setStatus(source, 'review')}>待确认</button>}
                <button className="icon-button subtle" title="编辑" onClick={() => setEditing(source)}><Pencil size={15} /></button>
              </div>
            </article>
          ))}
        </div>
      )}
      <SourceModal open={Boolean(editing)} source={editing} episodes={options.episodes} versions={options.versions} groups={groups} onClose={() => setEditing(null)} onSaved={load} />
    </div>
  );
}
