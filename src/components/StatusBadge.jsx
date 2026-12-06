import { SOURCE_STATUS, WATCH_LABELS } from '../lib/constants.js';

export function SourceStatusBadge({ status }) {
  const item = SOURCE_STATUS[status] || SOURCE_STATUS.unknown;
  return <span className={`badge badge-${item.tone}`}><i />{item.label}</span>;
}

export function WatchStatusBadge({ status }) {
  return <span className={`badge badge-watch badge-watch-${status}`}>{WATCH_LABELS[status] || '未标记'}</span>;
}

export function MetaBadge({ children, tone = 'neutral' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
