import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Clapperboard, Eye, EyeOff, LockKeyhole, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { FormError } from '../components/Forms.jsx';

export default function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!loading && user) return <Navigate to="/" replace />;

  async function submit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await login(username.trim(), password);
      navigate(location.state?.from || '/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login-page">
      <section className="login-story">
        <div className="login-brand"><span className="brand-mark"><Clapperboard size={23} /></span><strong>幕间</strong></div>
        <div className="story-content">
          <p className="eyebrow">A PRIVATE SCREENING ROOM</p>
          <h1>好片不怕难找，<br /><em>看到哪都记得。</em></h1>
          <p>把散落在微博、B站和网盘的片源收进同一间放映室。<br />字幕、备用链接和观看进度，都井井有条。</p>
          <div className="story-features">
            <span><Users size={16} />好友共享片库</span>
            <span><LockKeyhole size={16} />私人邀请访问</span>
          </div>
        </div>
        <div className="story-stack" aria-hidden="true">
          <div className="story-poster poster-a"><span>夜<br />航</span><small>NIGHT FLIGHT</small></div>
          <div className="story-poster poster-b"><span>综<br />艺<br />档</span><small>EPISODE 08</small></div>
          <div className="story-card"><span className="live-dot" /><div><strong>继续观看</strong><small>第 8 期 · 32:18</small></div><div className="mini-progress"><i /></div></div>
        </div>
        <p className="story-footnote">为少数认真看片的人保留一处角落。</p>
      </section>
      <section className="login-form-side">
        <div className="login-form-wrap">
          <p className="eyebrow">WELCOME BACK</p>
          <h2>回到放映室</h2>
          <p className="muted">使用管理员分配的账号登录。本站不开放公开注册。</p>
          <form onSubmit={submit} className="login-form">
            <label className="field"><span className="field-label">用户名</span>
              <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required autoFocus />
            </label>
            <label className="field"><span className="field-label">密码</span>
              <div className="password-input">
                <input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
                <button type="button" className="icon-button subtle" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? '隐藏密码' : '显示密码'}>
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
            </label>
            <FormError>{error}</FormError>
            <button className="button button-primary button-large" disabled={submitting || !username || !password}>
              {submitting ? '正在验证…' : '进入片库'}<ArrowRight size={18} />
            </button>
          </form>
          <p className="login-help">首次部署？管理员账号由服务端环境变量或启动日志生成。</p>
        </div>
      </section>
    </div>
  );
}
