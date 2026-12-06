import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Clapperboard, LayoutDashboard, LibraryBig, Captions, Unlink2, UserRound,
  Settings, Plus, Search, Menu, X, LogOut, ChevronRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';

const navigation = [
  { to: '/', label: '首页', icon: LayoutDashboard, end: true },
  { to: '/library', label: '片库', icon: LibraryBig },
  { to: '/subtitles', label: '字幕库', icon: Captions },
  { to: '/sources?status=dead', label: '失效来源', icon: Unlink2 },
];

export default function AppLayout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => setMenuOpen(false), [location.pathname, location.search]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (location.pathname === '/library') setQuery(params.get('q') || '');
  }, [location.pathname, location.search]);

  function submitSearch(event) {
    event.preventDefault();
    const q = query.trim();
    navigate(q ? `/library?q=${encodeURIComponent(q)}` : '/library');
  }

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <div className="app-shell">
      {menuOpen && <button className="sidebar-scrim" aria-label="关闭菜单" onClick={() => setMenuOpen(false)} />}
      <aside className={`sidebar ${menuOpen ? 'is-open' : ''}`}>
        <div className="brand">
          <span className="brand-mark"><Clapperboard size={22} strokeWidth={1.8} /></span>
          <span><strong>幕间</strong><small>私人放映室</small></span>
          <button className="icon-button sidebar-close" onClick={() => setMenuOpen(false)} aria-label="关闭菜单"><X size={20} /></button>
        </div>
        <button className="button button-primary add-title-button" onClick={() => navigate('/titles/new')}>
          <Plus size={18} /> 收录新作品
        </button>
        <nav className="main-nav" aria-label="主导航">
          <p className="nav-label">我的片库</p>
          {navigation.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              <Icon size={19} strokeWidth={1.8} /><span>{label}</span><ChevronRight className="nav-chevron" size={15} />
            </NavLink>
          ))}
          <p className="nav-label nav-label-secondary">账户</p>
          <NavLink to="/profile" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <UserRound size={19} strokeWidth={1.8} /><span>个人中心</span>
          </NavLink>
          {user?.role === 'admin' && (
            <NavLink to="/admin" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              <Settings size={19} strokeWidth={1.8} /><span>成员与管理</span>
            </NavLink>
          )}
        </nav>
        <div className="sidebar-footer">
          <div className="user-avatar">{user?.displayName?.slice(0, 1).toUpperCase()}</div>
          <div className="user-meta"><strong>{user?.displayName}</strong><span>{user?.role === 'admin' ? '管理员' : '成员'}</span></div>
          <button className="icon-button subtle" onClick={handleLogout} title="退出登录" aria-label="退出登录"><LogOut size={17} /></button>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <button className="icon-button mobile-menu" onClick={() => setMenuOpen(true)} aria-label="打开菜单"><Menu size={22} /></button>
          <form className="global-search" onSubmit={submitSearch} role="search">
            <Search size={18} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索作品、字幕组、备注…" aria-label="搜索片库" />
            <kbd>↵</kbd>
          </form>
          <button className="button button-secondary top-add" onClick={() => navigate('/titles/new')}><Plus size={17} />添加</button>
          <button className="top-avatar" onClick={() => navigate('/profile')} aria-label="个人中心">{user?.displayName?.slice(0, 1).toUpperCase()}</button>
        </header>
        <main className="page-content"><Outlet /></main>
      </div>
    </div>
  );
}
