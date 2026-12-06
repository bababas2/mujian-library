import { Clapperboard } from 'lucide-react';

export default function EmptyState({ icon: Icon = Clapperboard, title, description, action, compact = false }) {
  return (
    <div className={`empty-state ${compact ? 'empty-compact' : ''}`}>
      <span className="empty-icon"><Icon size={26} strokeWidth={1.6} /></span>
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}
