import { Link } from 'react-router-dom';
import { Clapperboard } from 'lucide-react';

export default function NotFoundPage() {
  return <div className="simple-auth-page"><div className="simple-auth-brand"><span className="brand-mark"><Clapperboard size={22} /></span><strong>幕间</strong></div><div className="simple-auth-card"><p className="eyebrow">404 · SCENE NOT FOUND</p><h1>这一幕不存在</h1><p className="muted">链接可能有误，或者作品已经被删除。</p><Link to="/" className="button button-primary">回到首页</Link></div></div>;
}
