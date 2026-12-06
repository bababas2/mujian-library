import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Filter, LayoutGrid, List, Plus, Search, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { PageHeading } from '../components/Forms.jsx';
import TitleCard from '../components/TitleCard.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Spinner from '../components/Spinner.jsx';
import { AIRING_LABELS, KIND_LABELS, WATCH_LABELS } from '../lib/constants.js';
import { formatDate } from '../lib/format.js';

export default function LibraryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const [data, setData] = useState({ titles: [], pagination: { total: 0 } });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchInput, setSearchInput] = useState(searchParams.get('q') || '');
  const [view, setView] = useState('grid');
  const [filtersOpen, setFiltersOpen] = useState(false);

  const query = searchParams.toString();
  const get = (key) => searchParams.get(key) || '';

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await api(`/titles?${query}&limit=100`);
      setData(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setSearchInput(get('q')); }, [searchParams]);

  function updateFilter(key, value) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
  }

  function submitSearch(event) {
    event.preventDefault();
    updateFilter('q', searchInput.trim());
  }

  function clearFilters() {
    setSearchInput('');
    setSearchParams({}, { replace: true });
  }

  const activeFilterCount = ['kind', 'watchStatus', 'airingStatus', 'sourceStatus', 'favorite', 'hasSubtitles', 'tag'].filter((key) => get(key)).length;

  return (
    <div className="library-page page-enter">
      <PageHeading
        eyebrow="THE LIBRARY"
        title="片库"
        description={`共找到 ${data.pagination.total || 0} 部作品。所有成员共享片源，观看进度各自独立。`}
        actions={<button className="button button-primary" onClick={() => navigate('/titles/new')}><Plus size={17} />收录作品</button>}
      />
      <div className="library-toolbar">
        <form className="library-search" onSubmit={submitSearch}>
          <Search size={18} />
          <input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="搜索作品、原名、字幕组、标签或备注" />
          {searchInput && <button type="button" className="icon-button subtle" onClick={() => { setSearchInput(''); updateFilter('q', ''); }} aria-label="清空搜索"><X size={16} /></button>}
        </form>
        <button className={`button button-secondary filter-toggle ${filtersOpen || activeFilterCount ? 'active' : ''}`} onClick={() => setFiltersOpen((v) => !v)}>
          <Filter size={16} />筛选{activeFilterCount ? ` · ${activeFilterCount}` : ''}
        </button>
        <select className="select-compact" value={get('sort') || 'added'} onChange={(e) => updateFilter('sort', e.target.value)} aria-label="排序方式">
          <option value="added">最近加入</option>
          <option value="updated">最近更新</option>
          <option value="watched">最近观看</option>
          <option value="latest">最近播出</option>
          <option value="name">名称排序</option>
          <option value="year">年份排序</option>
          <option value="rating">我的评分</option>
        </select>
        <div className="view-switch">
          <button className={`icon-button ${view === 'grid' ? 'active' : ''}`} onClick={() => setView('grid')} aria-label="海报视图"><LayoutGrid size={17} /></button>
          <button className={`icon-button ${view === 'list' ? 'active' : ''}`} onClick={() => setView('list')} aria-label="列表视图"><List size={18} /></button>
        </div>
      </div>

      {filtersOpen && (
        <div className="filter-panel">
          <label><span>类型</span><select value={get('kind')} onChange={(e) => updateFilter('kind', e.target.value)}><option value="">全部类型</option>{Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label><span>我的状态</span><select value={get('watchStatus')} onChange={(e) => updateFilter('watchStatus', e.target.value)}><option value="">全部状态</option>{Object.entries(WATCH_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label><span>连载状态</span><select value={get('airingStatus')} onChange={(e) => updateFilter('airingStatus', e.target.value)}><option value="">全部</option>{Object.entries(AIRING_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label><span>来源状态</span><select value={get('sourceStatus')} onChange={(e) => updateFilter('sourceStatus', e.target.value)}><option value="">全部</option><option value="valid">有可用来源</option><option value="dead">含失效来源</option><option value="review">含待确认来源</option><option value="unknown">含未检查来源</option></select></label>
          <label><span>快捷条件</span><select value={get('favorite') === 'true' ? 'favorite' : get('hasSubtitles') || ''} onChange={(e) => {
            updateFilter('favorite', e.target.value === 'favorite' ? 'true' : '');
            updateFilter('hasSubtitles', e.target.value === 'subtitles' ? 'true' : '');
          }}><option value="">不限</option><option value="favorite">我的收藏</option><option value="subtitles">有字幕记录</option></select></label>
          <button className="text-link clear-filters" onClick={clearFilters}>清空筛选</button>
        </div>
      )}

      {loading ? <Spinner /> : error ? <EmptyState title="加载失败" description={error} action={<button className="button button-secondary" onClick={load}>重试</button>} /> : data.titles.length === 0 ? (
        <EmptyState title="没有找到匹配的作品" description="试试其他关键词，或清空筛选条件。也可以收录一部新作品。" action={<div className="button-row"><button className="button button-secondary" onClick={clearFilters}>清空筛选</button><button className="button button-primary" onClick={() => navigate('/titles/new')}><Plus size={17} />收录作品</button></div>} />
      ) : view === 'grid' ? (
        <div className="title-grid library-grid">{data.titles.map((title) => <TitleCard key={title.id} title={title} />)}</div>
      ) : (
        <div className="title-list">
          <div className="title-list-header"><span>作品</span><span>类型 / 年份</span><span>观看进度</span><span>最近更新</span></div>
          {data.titles.map((title) => (
            <a href={`/titles/${title.id}`} key={title.id} className="title-list-row" onClick={(e) => { e.preventDefault(); navigate(`/titles/${title.id}`); }}>
              <div className="list-title-cell"><Poster title={title} src={title.posterUrl} link={false} size="small" /><div><strong>{title.name}</strong><span>{title.originalName || title.aliases || '—'}</span></div></div>
              <span>{KIND_LABELS[title.kind]}{title.year ? ` · ${title.year}` : ''}</span>
              <span>{title.episodeCount ? `${title.watchedCount} / ${title.episodeCount} 集` : '暂无分集'}{title.deadCount > 0 && <em className="text-danger"> · {title.deadCount} 个失效源</em>}</span>
              <span>{formatDate(title.updatedAt, true)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
