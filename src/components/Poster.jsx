import { useState } from 'react';
import { Link } from 'react-router-dom';
import { titleInitials } from '../lib/format.js';
import { posterImageUrl } from '../lib/posters.js';

export default function Poster({ title, src, className = '', link = true, size = 'medium' }) {
  const [failedSrc, setFailedSrc] = useState('');
  const imageUrl = posterImageUrl(src);
  const content = (
    <div className={`poster poster-${size} ${className}`}>
      {imageUrl && imageUrl !== failedSrc ? (
        <img key={imageUrl} src={imageUrl} alt={`${title?.name || title || '作品'}海报`} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedSrc(imageUrl)} />
      ) : (
        <div className="poster-placeholder"><span>{titleInitials(title?.name || title)}</span></div>
      )}
    </div>
  );
  return link ? <Link to={`/titles/${title.id}`} className="poster-link">{content}</Link> : content;
}
