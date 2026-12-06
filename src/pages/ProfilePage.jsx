import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2, Clock3, Download, Eye, EyeOff, KeyRound,
  LibraryBig, ShieldCheck,
} from 'lucide-react';
import { api, downloadFile } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { PageHeading, Field, FormError, SectionHeading } from '../components/Forms.jsx';
import Spinner from '../components/Spinner.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { WatchStatusBadge } from '../components/StatusBadge.jsx';
import { episodeFullLabel, formatRelative, formatSeconds } from '../lib/format.js';

export default function ProfilePage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    api('/progress/history?limit=50').then((result) => setHistory(result.episodes)).catch((err) => toast(err.message, 'error')).finally(() => setLoading(false));
  }, [toast]);

  async function changePassword(event) {
    event.preventDefault();
    setPasswordError('');
    if (password.newPassword !== password.confirm) return setPasswordError('两次输入的新密码不一致');
    if (password.newPassword.length < 10) return setPasswordError('新密码至少需要 10 个字符');
    setSavingPassword(true);
    try {
      await api('/auth/change-password', { method: 'POST', body: { currentPassword: password.currentPassword, newPassword: password.newPassword } });
      toast('密码已修改，其他设备上的登录已失效');
      setPassword({ currentPassword: '', newPassword: '', confirm: '' });
    } catch (err) { setPasswordError(err.message); } finally { setSavingPassword(false); }
  }

  async function exportPersonal() {
    setExporting(true);
    try {
      await downloadFile('/library/export', `screening-room-personal-${new Date().toISOString().slice(0, 10)}.json`);
      toast('个人资料 JSON 已导出');
    } catch (err) { toast(err.message, 'error'); } finally { setExporting(false); }
  }

  return (
    <div className="profile-page page-enter">
      <PageHeading eyebrow="YOUR SCREENING LOG" title="个人中心" description="观看进度、评分和笔记只属于你，不会与其他成员互相覆盖。" />
      <div className="profile-grid">
        <section className="profile-identity-card">
          <div className="profile-avatar">{user.displayName.slice(0, 1).toUpperCase()}</div>
          <div><h2>{user.displayName}</h2><p>@{user.username}</p><span className="badge badge-lime">{user.role === 'admin' ? <ShieldCheck size={13} /> : <LibraryBig size={13} />}{user.role === 'admin' ? '管理员' : '片库成员'}</span></div>
          <div className="profile-stats">
            <div><strong>{history.filter((item) => item.progress.status === 'watched').length}</strong><span>最近已看分集</span></div>
            <div><strong>{history.filter((item) => item.progress.status === 'watching').length}</strong><span>正在观看</span></div>
          </div>
        </section>
        <section className="form-card">
          <SectionHeading title="导出我的资料" description="包含共享作品、分集、来源和字幕信息，以及你的个人观看记录、评分和笔记。" />
          <button className="button button-secondary" onClick={exportPersonal} disabled={exporting}><Download size={17} />{exporting ? '正在导出…' : '下载个人 JSON 备份'}</button>
          <p className="form-hint">字幕原文件不包含在个人 JSON 中，请在字幕库单独下载；管理员可导出完整 ZIP 备份。</p>
        </section>
        <section className="form-card password-card">
          <SectionHeading title="修改密码" description="修改成功后，其他设备上的会话会退出，当前设备保持登录。" />
          <form className="form-grid" onSubmit={changePassword}>
            <Field label="当前密码"><input type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password.currentPassword} onChange={(e) => setPassword({ ...password, currentPassword: e.target.value })} required /></Field>
            <Field label="新密码" hint="至少 10 个字符"><div className="password-input"><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" minLength={10} value={password.newPassword} onChange={(e) => setPassword({ ...password, newPassword: e.target.value })} required /><button type="button" className="icon-button subtle" onClick={() => setShowPassword((v) => !v)}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></Field>
            <Field label="确认新密码"><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password.confirm} onChange={(e) => setPassword({ ...password, confirm: e.target.value })} required /></Field>
            <FormError>{passwordError}</FormError>
            <div><button className="button button-primary" disabled={savingPassword}><KeyRound size={16} />{savingPassword ? '保存中…' : '修改密码'}</button></div>
          </form>
        </section>
      </div>

      <section className="content-section history-section">
        <SectionHeading title="观看历史" description="最近更新的播放进度和观看标记" />
        {loading ? <Spinner /> : history.length === 0 ? <EmptyState icon={Clock3} title="还没有观看记录" description="在作品详情中标记已看，或打开一个直链视频，进度会出现在这里。" action={<Link to="/library" className="button button-primary">去片库看看</Link>} /> : (
          <div className="history-list">
            {history.map((episode) => (
              <div className="history-row" key={episode.id}>
                <span className={`history-status ${episode.progress.status}`}>{episode.progress.status === 'watched' ? <CheckCircle2 size={19} /> : episode.progress.status === 'watching' ? <Clock3 size={19} /> : <LibraryBig size={19} />}</span>
                <div className="history-main"><Link to={`/titles/${episode.titleId}`}><strong>{episode.titleName}</strong></Link><p>{episodeFullLabel(episode, episode.titleKind)} · {formatRelative(episode.progress.updatedAt)}</p></div>
                <div className="history-progress"><div className="progress-track"><span style={{ width: `${episode.progress.durationSeconds ? Math.min(100, episode.progress.positionSeconds / episode.progress.durationSeconds * 100) : episode.progress.status === 'watched' ? 100 : 0}%` }} /></div><small>{episode.progress.status === 'watched' ? '已看完' : episode.progress.positionSeconds > 0 ? `${formatSeconds(episode.progress.positionSeconds)} / ${formatSeconds(episode.progress.durationSeconds)}` : episode.progress.status === 'watching' ? '手动标记在看' : '未开始'}</small></div>
                <WatchStatusBadge status={episode.progress.status === 'watched' ? 'completed' : episode.progress.status === 'watching' ? 'watching' : 'want'} />
                <Link to={`/watch/${episode.id}`} className="button button-ghost button-small">查看</Link>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
