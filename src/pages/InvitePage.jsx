import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Clapperboard } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { FormError, Field } from '../components/Forms.jsx';

export default function InvitePage() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { setUser } = useAuth();
  const [invite, setInvite] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ username: '', displayName: '', password: '' });
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api(`/auth/invites/${encodeURIComponent(token)}`).then(setInvite).catch((err) => setError(err.message)).finally(() => setLoading(false));
  }, [token]);

  function update(key, value) { setForm((current) => ({ ...current, [key]: value })); }

  async function submit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const data = await api(`/auth/invites/${encodeURIComponent(token)}/accept`, { method: 'POST', body: form });
      setUser(data.user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="simple-auth-page">
      <div className="simple-auth-brand"><span className="brand-mark"><Clapperboard size={22} /></span><strong>幕间</strong></div>
      <div className="simple-auth-card">
        <p className="eyebrow">YOU ARE INVITED</p>
        <h1>加入私人片库</h1>
        <p className="muted">{invite?.role === 'admin' ? '这份邀请包含管理员权限。' : '创建账号后即可浏览片库、添加片源，并记录自己的观看进度。'}</p>
        {loading && <p>正在验证邀请链接…</p>}
        <FormError>{error}</FormError>
        {invite && !error && (
          <form onSubmit={submit} className="stack-form">
            <Field label="用户名" required hint="2–80 个字符">
              <input value={form.username} onChange={(e) => update('username', e.target.value)} autoComplete="username" required minLength={2} maxLength={80} autoFocus />
            </Field>
            <Field label="显示名称"><input value={form.displayName} onChange={(e) => update('displayName', e.target.value)} maxLength={60} placeholder="朋友们怎么称呼你" /></Field>
            <Field label="密码" required hint="至少 10 个字符">
              <input type="password" value={form.password} onChange={(e) => update('password', e.target.value)} autoComplete="new-password" required minLength={10} />
            </Field>
            <button className="button button-primary button-large" disabled={submitting}>{submitting ? '正在创建…' : '创建账号并进入'}</button>
          </form>
        )}
        <p className="auth-switch"><Link to="/login">已有账号，返回登录</Link></p>
      </div>
    </div>
  );
}
