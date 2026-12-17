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
          <h1>私人放映室</h1>
          <p>集中管理微博、B 站和网盘片源，随时继续上次的观看进度。</p>
          <div className="story-features">
            <span><Users size={16} />好友共享片库</span>
            <span><LockKeyhole size={16} />私人邀请访问</span>
          </div>
        </div>
      </section>
      <section className="login-form-side">
        <div className="login-form-wrap">
          <h2>登录片库</h2>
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
        </div>
      </section>
    </div>
  );
}
