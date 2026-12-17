import { posterImageUrl } from '../lib/posters.js';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight, Bookmark, CirclePlay, Clock3, Heart,
  LibraryBig, Plus, Unlink2, Captions, ListVideo,
} from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { PageHeading, SectionHeading } from '../components/Forms.jsx';
import TitleCard from '../components/TitleCard.jsx';
import Poster from '../components/Poster.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Spinner from '../components/Spinner.jsx';
import { formatRelative, formatSeconds } from '../lib/format.js';

export default function DashboardPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/library/dashboard').then(setData).catch((err) => setError(err.message)).finally(() => setLoading(false));
  }, []);

  if (loading) return <Spinner label="正在整理你的片库…" />;
  if (error) return <EmptyState title="片库暂时无法加载" description={error} action={<button className="button button-secondary" onClick={() => location.reload()}>重新加载</button>} />;

  const hero = data.continueWatching[0];
  const hour = new Date().getHours();
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';

  return (
    <div className="dashboard-page page-enter">
      <PageHeading
        eyebrow={`${greeting}，${user.displayName}`}
        title="今天看点什么？"
        description={`你的片库已收藏 ${data.stats.titles} 部作品，${data.stats.episodes} 个分集。`}
        actions={<button className="button button-primary" onClick={() => navigate('/titles/new')}><Plus size={17} />收录作品</button>}
      />

      {hero && (
        <section className="continue-hero">
          <div className="hero-backdrop" style={hero.posterUrl ? { backgroundImage: `linear-gradient(90deg, rgba(12,12,12,.98) 18%, rgba(15,15,15,.88) 46%, rgba(18,18,18,.32)), url(${JSON.stringify(posterImageUrl(hero.posterUrl)).slice(1, -1)})` } : undefined} />
          <div className="hero-content">
            <p className="eyebrow"><span className="live-dot" />继续观看</p>
            <h2>{hero.titleName}</h2>
            <p className="hero-episode">{hero.label}{hero.title ? ` · ${hero.title}` : ''}</p>
            <div className="hero-progress-line">
              <div className="progress-track"><span style={{ width: `${hero.progressPercent}%` }} /></div>
              <span>{formatSeconds(hero.progress.positionSeconds)} / {hero.durationSeconds ? formatSeconds(hero.durationSeconds) : '未知时长'}</span>
            </div>
            <div className="hero-actions">
              <Link to={`/watch/${hero.id}`} className="button button-primary"><CirclePlay size={18} />继续播放</Link>
              <Link to={`/titles/${hero.titleId}`} className="button button-glass">查看详情<ArrowRight size={16} /></Link>
            </div>
          </div>
          <div className="hero-poster"><Poster title={{ id: hero.titleId, name: hero.titleName }} src={hero.posterUrl} link={false} /></div>
          <span className="hero-last-time">上次观看 · {formatRelative(hero.progress.updatedAt)}</span>
        </section>
      )}

      <div className="stats-grid">
        <Link to="/library?watchStatus=watching" className="stat-card">
          <span className="stat-icon"><Clock3 size={19} /></span>
          <div><strong>{data.stats.watchedEpisodes}</strong><span>已看分集</span></div>
        </Link>
        <Link to="/library?favorite=true" className="stat-card">
          <span className="stat-icon stat-lime"><Heart size={19} /></span>
          <div><strong>{data.stats.favorites}</strong><span>我的收藏</span></div>
        </Link>
        <Link to="/subtitles" className="stat-card">
          <span className="stat-icon stat-blue"><Captions size={19} /></span>
          <div><strong>{data.stats.subtitles}</strong><span>字幕记录</span></div>
        </Link>
        <Link to="/sources?status=dead" className={`stat-card ${data.stats.deadSources ? 'has-alert' : ''}`}>
          <span className="stat-icon stat-red"><Unlink2 size={19} /></span>
          <div><strong>{data.stats.deadSources}</strong><span>失效来源{data.stats.reviewSources ? ` · ${data.stats.reviewSources} 待确认` : ''}</span></div>
        </Link>
      </div>

      {data.nextUp.length > 0 && (
        <section className="content-section">
          <SectionHeading title="接着追下一集" description="根据最近观看记录，为你找到尚未看完的分集" action={<Link to="/profile" className="text-link">观看历史<ArrowRight size={15} /></Link>} />
          <div className="next-episodes-grid">
            {data.nextUp.slice(0, 4).map((episode) => (
              <Link to={`/titles/${episode.titleId}`} key={episode.id} className="next-episode-card">
                <span className="episode-number-block">{episode.titleKind === 'variety' ? '期' : '集'}<strong>{episode.episodeNumber ?? '—'}</strong></span>
                <div><strong>{episode.titleName}</strong><p>{episode.label}{episode.airDate ? ` · ${episode.airDate}` : ''}</p></div>
                <ArrowRight size={17} />
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className="content-section">
        <SectionHeading title="最近加入片库" description="朋友们刚刚收录或更新的作品" action={<Link to="/library?sort=updated" className="text-link">全部作品<ArrowRight size={15} /></Link>} />
        {data.recentTitles.length ? (
          <div className="title-grid">{data.recentTitles.slice(0, 6).map((title) => <TitleCard key={title.id} title={title} />)}</div>
        ) : (
          <EmptyState
            icon={LibraryBig}
            title="片库还是空的"
            description="从一部电影、一档综艺或一个快要失效的链接开始。"
            action={<Link to="/titles/new" className="button button-primary"><Plus size={17} />收录第一部作品</Link>}
          />
        )}
      </section>

      {data.watchlist.length > 0 && (
        <section className="content-section">
          <SectionHeading title="我的待看清单" action={<Link to="/library?watchStatus=want" className="text-link">查看全部<ArrowRight size={15} /></Link>} />
          <div className="title-grid">{data.watchlist.slice(0, 6).map((title) => <TitleCard key={title.id} title={title} />)}</div>
        </section>
      )}

      {!hero && data.recentTitles.length > 0 && (
        <section className="dashboard-tip">
          <Bookmark size={20} />
          <div><strong>从一个链接开始整理</strong><p>进入作品详情，可以添加备用片源、提取码和字幕文件。</p></div>
          <ListVideo size={20} />
        </section>
      )}
    </div>
  );
}
