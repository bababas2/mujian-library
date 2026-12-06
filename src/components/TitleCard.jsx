import { Link } from 'react-router-dom';
import { Heart, Play } from 'lucide-react';
import Poster from './Poster.jsx';
import { AIRING_LABELS, KIND_LABELS } from '../lib/constants.js';
import { formatRelative } from '../lib/format.js';

export default function TitleCard({ title, progress, compact = false }) {
  const percent = progress?.progressPercent || (progress?.durationSeconds > 0
    ? Math.round(progress.positionSeconds / progress.durationSeconds * 100)
    : 0);
  return (
    <article className={`title-card ${compact ? 'title-card-compact' : ''}`}>
      <div className="poster-wrap">
        <Poster title={title} src={title.posterUrl} />
        <span className="poster-play" aria-hidden="true"><Play size={18} fill="currentColor" /></span>
        {title.personal?.isFavorite && <span className="favorite-mark"><Heart size={14} fill="currentColor" /></span>}
        {percent > 0 && <div className="poster-progress"><span style={{ width: `${percent}%` }} /></div>}
      </div>
      <div className="title-card-body">
        <div className="title-card-heading">
          <Link to={`/titles/${title.id}`} title={title.name}>{title.name}</Link>
          {title.deadCount > 0 && <span className="dot-danger" title={`${title.deadCount} 个失效来源`} />}
        </div>
        <p className="title-card-meta">
          <span>{KIND_LABELS[title.kind]}</span>
          {title.year && <span>{title.year}</span>}
          <span>{AIRING_LABELS[title.airingStatus]}</span>
        </p>
        {!compact && (
          <p className="title-card-sub">
            {title.episodeCount > 0 ? `${title.watchedCount}/${title.episodeCount} 集已看` : '暂无分集'}
            <span> · </span>{title.subtitleCount} 条字幕
          </p>
        )}
        {progress && <p className="card-progress-text">{progress.label} · {progress.progressPercent ? `${progress.progressPercent}%` : formatRelative(progress.updatedAt)}</p>}
      </div>
    </article>
  );
}
