import { useState } from 'react';
import { Link } from 'react-router-dom';
import { titleInitials } from '../lib/format.js';

export default function Poster({ title, src, className = '', link = true, size = 'medium' }) {
  const [failed, setFailed] = useState(false);
  const content = (
    <div className={`poster poster-${size} ${className}`}>
      {src && !failed ? (
        <img src={src} alt={`${title?.name || title || '作品'}海报`} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        <div className="poster-placeholder"><span>{titleInitials(title?.name || title)}</span><small>POSTER</small></div>
      )}
    </div>
  );
  return link ? <Link to={`/titles/${title.id}`} className="poster-link">{content}</Link> : content;
}
