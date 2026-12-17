import { useCallback, useEffect, useState } from 'react';
import {
  Copy, Database, Download, Link2, Pencil, Plus, ShieldCheck, Trash2, UserCheck, UserMinus, UserPlus, Users,
} from 'lucide-react';
import { api, copyText, downloadFile } from '../lib/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { PageHeading, SectionHeading, Field, FormError } from '../components/Forms.jsx';
import Spinner from '../components/Spinner.jsx';
import Modal from '../components/Modal.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import { formatDate, formatRelative } from '../lib/format.js';

function PlatformCookieForm({ provider, label, hint, status, saved, refreshStatus }) {
  const { toast } = useToast();
  const [input, setInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function update(remove = false) {
    setSaving(true);
    setError('');
    try {
      await api(`/lookup/${provider}-cookie`, remove
        ? { method: 'DELETE' }
        : { method: 'PUT', body: { cookie: input } });
      setInput('');
      toast(remove ? `已移除网页保存的${label} Cookie` : `${label} Cookie 已保存`);
      await refreshStatus();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="form-grid" onSubmit={(event) => { event.preventDefault(); update(); }}>
      <Field label={`${label} Cookie`} hint={hint}>
        <input type="password" name={`${provider}-session`} value={input} autoComplete="off"
          spellCheck={false} maxLength={8192} disabled={saving} onChange={(event) => setInput(event.target.value)} />
      </Field>
      <p className="form-hint" role="status">{status}</p>
      <FormError>{error}</FormError>
      <div className="button-row">
        <button type="submit" className="button button-primary" disabled={saving || !input.trim()}>
          {saving ? '处理中…' : `保存${label} Cookie`}
        </button>
        {saved && (
          <button type="button" className="button button-secondary" disabled={saving} onClick={() => update(true)}>
            移除网页保存的{label} Cookie
          </button>
        )}
      </div>
    </form>
  );
}

export default function AdminPage() {
  const { user: currentUser } = useAuth();
  const { toast } = useToast();
  const [users, setUsers] = useState([]);
  const [invites, setInvites] = useState([]);
  const [activities, setActivities] = useState([]);
  const [loading, setLoading] = useState(true);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteRole, setInviteRole] = useState('member');
  const [inviteDays, setInviteDays] = useState(7);
  const [newInvite, setNewInvite] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [userAction, setUserAction] = useState(null);
  const [parsers, setParsers] = useState([]);
  const [parserModal, setParserModal] = useState({ open: false, parser: null });
  const [parserForm, setParserForm] = useState({ name: '', urlTemplate: '', sortOrder: 0, enabled: true, note: '' });
  const [parserError, setParserError] = useState('');
  const [parserSaving, setParserSaving] = useState(false);
  const [parserDelete, setParserDelete] = useState(null);
  const [cookieStatus, setCookieStatus] = useState({ bilibiliCookie: false });
  const load = useCallback(async () => {
    try {
      const [userData, inviteData, activityData, parserData, statusData] = await Promise.all([
        api('/auth/users'), api('/auth/invites'), api('/library/activity'), api('/parsers?all=1'), api('/lookup/status'),
      ]);
      setUsers(userData.users);
      setInvites(inviteData.invites);
      setActivities(activityData.activities);
      setParsers(parserData.parsers);
      setCookieStatus(statusData);
    } catch (err) { toast(err.message, 'error'); } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  async function refreshCookieStatus() {
    setCookieStatus(await api('/lookup/status'));
  }

  async function createInvite(event) {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      const result = await api('/auth/invites', { method: 'POST', body: { role: inviteRole, expiresInDays: inviteDays } });
      setNewInvite(result.invite);
      load();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  async function updateUser(user, patch) {
    try {
      const result = await api(`/auth/users/${user.id}`, { method: 'PATCH', body: patch });
      setUsers((old) => old.map((item) => item.id === user.id ? result.user : item));
      toast('成员权限已更新');
      setUserAction(null);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function backup(kind) {
    try {
      if (kind === 'zip') await downloadFile('/library/backup', `screening-room-backup-${new Date().toISOString().slice(0, 10)}.zip`);
      else await downloadFile('/library/export', `screening-room-full-${new Date().toISOString().slice(0, 10)}.json`);
      toast('备份已开始下载');
    } catch (err) { toast(err.message, 'error'); }
  }

  function openParserModal(parser) {
    setParserError('');
    setParserForm(parser
      ? { name: parser.name, urlTemplate: parser.urlTemplate, sortOrder: parser.sortOrder, enabled: parser.enabled, note: parser.note }
      : { name: '', urlTemplate: '', sortOrder: 0, enabled: true, note: '' });
    setParserModal({ open: true, parser });
  }

  async function saveParser(event) {
    event.preventDefault();
    setParserSaving(true);
    setParserError('');
    try {
      const body = {
        name: parserForm.name,
        urlTemplate: parserForm.urlTemplate,
        sortOrder: Number(parserForm.sortOrder) || 0,
        enabled: parserForm.enabled,
        note: parserForm.note,
      };
      if (parserModal.parser) await api(`/parsers/${parserModal.parser.id}`, { method: 'PATCH', body });
      else await api('/parsers', { method: 'POST', body });
      toast(parserModal.parser ? '解析接口已更新' : '解析接口已添加');
      setParserModal({ open: false, parser: null });
      await load();
    } catch (err) { setParserError(err.message); } finally { setParserSaving(false); }
  }

  async function deleteParser() {
    await api(`/parsers/${parserDelete.id}`, { method: 'DELETE', body: { confirm: true } });
    toast('解析接口已删除');
    setParserDelete(null);
    await load();
  }

  if (loading) return <Spinner />;

  return (
    <div className="admin-page page-enter">
      <PageHeading eyebrow="MEMBERS & DATA" title="成员与管理" description="邀请可信的朋友加入，维护角色权限，并定期备份片库。" actions={<button className="button button-primary" onClick={() => { setInviteOpen(true); setNewInvite(null); setError(''); }}><UserPlus size={17} />邀请成员</button>} />
      <div className="admin-summary">
        <div><Users size={20} /><strong>{users.length}</strong><span>成员账号</span></div>
        <div><ShieldCheck size={20} /><strong>{users.filter((user) => user.role === 'admin').length}</strong><span>管理员</span></div>
        <div><Link2 size={20} /><strong>{invites.filter((invite) => !invite.usedAt && new Date(invite.expiresAt) > new Date()).length}</strong><span>有效邀请</span></div>
      </div>

      <section className="form-card admin-users">
        <SectionHeading title="成员" description="普通成员可增改作品、片源和字幕；删除及成员管理仅管理员可用。" />
        <div className="data-table-container">
          <table className="data-table">
            <thead><tr><th>成员</th><th>角色</th><th>状态</th><th>已看分集</th><th>加入时间</th><th>操作</th></tr></thead>
            <tbody>{users.map((user) => (
              <tr key={user.id}>
                <td><div className="member-cell"><span className="user-avatar">{user.displayName.slice(0, 1)}</span><div><strong>{user.displayName}{user.id === currentUser.id && <small>你</small>}</strong><span>@{user.username}</span></div></div></td>
                <td><select className="table-select" value={user.role} disabled={user.id === currentUser.id} onChange={(e) => updateUser(user, { role: e.target.value })}><option value="member">成员</option><option value="admin">管理员</option></select></td>
                <td><span className={`status-dot-text ${user.status}`}>{user.status === 'active' ? '正常' : '已停用'}</span></td>
                <td>{user.watchedEpisodes}</td>
                <td>{formatDate(user.createdAt)}</td>
                <td>{user.id !== currentUser.id && <button className="button button-ghost button-small" onClick={() => setUserAction(user)}>{user.status === 'active' ? <><UserMinus size={15} />停用</> : <><UserCheck size={15} />启用</>}</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      <div className="admin-two-columns">
        <section className="form-card">
          <SectionHeading title="数据备份" description="完整备份包含全部资料、成员观看记录和字幕原文件。" />
          <div className="backup-actions">
            <div><Database size={22} /><div><strong>ZIP 完整备份</strong><p>结构化 JSON + 全部已上传字幕文件</p></div><button className="button button-secondary button-small" onClick={() => backup('zip')}><Download size={15} />下载 ZIP</button></div>
            <div><Download size={22} /><div><strong>完整 JSON 资料</strong><p>便于查看和迁移，不包含字幕二进制文件</p></div><button className="button button-ghost button-small" onClick={() => backup('json')}>导出 JSON</button></div>
          </div>
          <p className="form-hint">为保护隐私，管理端导出不包含成员评分和私人笔记，但保留观看状态、进度与收藏。请妥善保存备份；当前版本不提供网页端导入。</p>
        </section>
        <section className="form-card">
          <SectionHeading title="邀请记录" description="每个邀请链接只能使用一次。" />
          <div className="invite-history">
            {invites.slice(0, 8).map((invite) => <div key={invite.id}><span className={`invite-state ${invite.usedAt ? 'used' : new Date(invite.expiresAt) <= new Date() ? 'expired' : 'active'}`}>{invite.usedAt ? '已使用' : new Date(invite.expiresAt) <= new Date() ? '已过期' : '有效'}</span><strong>{invite.role === 'admin' ? '管理员邀请' : '成员邀请'}</strong><small>{invite.usedByName ? `${invite.usedByName} · ` : ''}{formatRelative(invite.createdAt)}</small></div>)}
            {!invites.length && <p className="inline-empty">还没有创建过邀请。</p>}
          </div>
        </section>
      </div>

      <section className="form-card">
        <SectionHeading
          title="解析接口"
          description="用于微博等来源的站内解析播放。模板必须包含 {url} 占位符，例如 https://jx.example.com/?url={url}。"
          action={<button className="button button-secondary button-small" onClick={() => openParserModal(null)}><Plus size={15} />添加解析接口</button>}
        />
        {parsers.length === 0 ? <p className="inline-empty">还没有解析接口。添加后，微博等来源就可以站内解析播放；B 站使用官方内嵌播放器，不需要解析接口。</p> : (
          <div className="data-table-container">
            <table className="data-table">
              <thead><tr><th>名称</th><th>模板</th><th>状态</th><th>排序</th><th>备注</th><th>操作</th></tr></thead>
              <tbody>{parsers.map((parser) => (
                <tr key={parser.id}>
                  <td><strong>{parser.name}</strong></td>
                  <td><code className="parser-template">{parser.urlTemplate}</code></td>
                  <td><span className={`status-dot-text ${parser.enabled ? 'active' : 'disabled'}`}>{parser.enabled ? '已启用' : '已停用'}</span></td>
                  <td>{parser.sortOrder}</td>
                  <td>{parser.note || '—'}</td>
                  <td><div className="button-row">
                    <button className="icon-button subtle" title="编辑解析接口" onClick={() => openParserModal(parser)}><Pencil size={15} /></button>
                    <button className="icon-button subtle danger-hover" title="删除解析接口" onClick={() => setParserDelete(parser)}><Trash2 size={15} /></button>
                  </div></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        <p className="form-hint">第三方解析服务会看到来源链接与访问者 IP，请优先使用 https 接口；解析结果只在播放时实时使用，不会保存到数据库。</p>
        <PlatformCookieForm provider="bilibili" label="B 站" saved={cookieStatus.bilibiliCookieSaved}
          hint="粘贴 SESSDATA 的值，或包含它的整段 Cookie。保存后立即生效。"
          status={cookieStatus.bilibiliCookie
            ? (cookieStatus.bilibiliLogin === true
              ? '已配置，测试视频返回 1080P 或更高档位'
              : cookieStatus.bilibiliLogin === false
                ? '已配置，测试视频未返回高清档位，请检查 B 站登录状态'
                : '已配置，暂时无法向 B 站验证高清档位')
            : '未配置，B 站使用官方内嵌播放器'}
          refreshStatus={refreshCookieStatus} />
        <PlatformCookieForm provider="quark" label="夸克网盘" saved={cookieStatus.quarkCookieSaved}
          hint="登录 pan.quark.cn 后，粘贴请求头里的完整 Cookie。保存后重新打开播放页。"
          status={cookieStatus.quarkCookie ? '已配置，取播放地址时会使用此登录会话' : '未配置，夸克分享仅可列出文件'}
          refreshStatus={refreshCookieStatus} />
        <PlatformCookieForm provider="weibo" label="微博" saved={cookieStatus.weiboCookieSaved}
          hint="登录 weibo.com 后，粘贴请求头里的完整 Cookie，保留其中的 XSRF-TOKEN。"
          status={cookieStatus.weiboCookie ? '已配置，解析时会使用此登录会话' : '未配置，解析仅使用公开接口'}
          refreshStatus={refreshCookieStatus} />
        <p className="form-hint">UC Cookie：{cookieStatus.ucCookie ? '已配置（UC 分享可在站内播放）' : '未配置（UC 分享只能列文件，无法取播放地址）'}。登录 drive.uc.cn 后复制整段 Cookie，在本机 .env 设置 UC_COOKIE；修改后需重启服务。</p>
      </section>

      <section className="form-card activity-card">
        <SectionHeading title="最近操作" description="记录新增、编辑、删除和备份等关键操作，最多显示最近 200 条。" />
        <div className="activity-list">
          {activities.slice(0, 30).map((activity) => <div key={activity.id}><span>{activity.userName}</span><p>{activity.summary || activity.action}</p><time>{formatRelative(activity.createdAt)}</time></div>)}
        </div>
      </section>

      <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title={newInvite ? '邀请链接已生成' : '邀请新成员'} description={newInvite ? '链接仅显示这一次，请复制后发送给对方。' : '被邀请人无需公开注册，链接使用一次后失效。'} footer={newInvite ? <button className="button button-primary" onClick={() => setInviteOpen(false)}>完成</button> : <><button className="button button-secondary" onClick={() => setInviteOpen(false)}>取消</button><button type="submit" form="invite-form" className="button button-primary" disabled={saving}>{saving ? '生成中…' : '生成邀请链接'}</button></>}>
        {newInvite ? <div className="invite-result"><input readOnly value={`${window.location.origin}${newInvite.invitePath}`} onFocus={(e) => e.target.select()} /><button className="button button-primary" onClick={async () => { if (await copyText(`${window.location.origin}${newInvite.invitePath}`)) toast('邀请链接已复制'); }}><Copy size={16} />复制链接</button><p className="form-hint">{newInvite.role === 'admin' ? '管理员邀请' : '普通成员邀请'} · 有效期至 {formatDate(newInvite.expiresAt, true)}</p></div> : <form id="invite-form" className="form-grid" onSubmit={createInvite}>
          <Field label="成员角色"><select value={inviteRole} onChange={(e) => setInviteRole(e.target.value)}><option value="member">普通成员：可增改内容</option><option value="admin">管理员：可删除和管理成员</option></select></Field>
          <Field label="有效天数"><select value={inviteDays} onChange={(e) => setInviteDays(e.target.value)}><option value="1">1 天</option><option value="7">7 天</option><option value="30">30 天</option></select></Field>
          <FormError>{error}</FormError>
        </form>}
      </Modal>

      <ConfirmDialog open={Boolean(userAction)} onClose={() => setUserAction(null)} onConfirm={() => updateUser(userAction, { status: userAction?.status === 'active' ? 'disabled' : 'active' })} title={userAction?.status === 'active' ? '停用成员' : '启用成员'} message={userAction?.status === 'active' ? `确定停用 ${userAction?.displayName} 吗？其登录会话会立即失效，个人观看记录仍会保留。` : `确定重新启用 ${userAction?.displayName} 吗？`} confirmText={userAction?.status === 'active' ? '确认停用' : '确认启用'} />

      <Modal
        open={parserModal.open}
        onClose={() => setParserModal({ open: false, parser: null })}
        title={parserModal.parser ? '编辑解析接口' : '添加解析接口'}
        description="模板中的 {url} 会替换为来源链接的 URL 编码结果。"
        footer={<>
          <button className="button button-secondary" onClick={() => setParserModal({ open: false, parser: null })} disabled={parserSaving}>取消</button>
          <button type="submit" form="parser-form" className="button button-primary" disabled={parserSaving}>{parserSaving ? '保存中…' : '保存'}</button>
        </>}
      >
        <form id="parser-form" className="form-grid" onSubmit={saveParser}>
          <Field label="名称" required><input value={parserForm.name} onChange={(e) => setParserForm({ ...parserForm, name: e.target.value })} maxLength={60} /></Field>
          <Field label="排序" hint="数字越小越靠前"><input type="number" min="0" max="999" value={parserForm.sortOrder} onChange={(e) => setParserForm({ ...parserForm, sortOrder: e.target.value })} /></Field>
          <Field label="模板" hint="必须包含 {url}" className="field-wide"><input value={parserForm.urlTemplate} onChange={(e) => setParserForm({ ...parserForm, urlTemplate: e.target.value })} placeholder="https://jx.example.com/?url={url}" /></Field>
          <Field label="备注" className="field-wide"><input value={parserForm.note} onChange={(e) => setParserForm({ ...parserForm, note: e.target.value })} maxLength={500} /></Field>
          <div className="checkbox-row field-wide"><label><input type="checkbox" checked={parserForm.enabled} onChange={(e) => setParserForm({ ...parserForm, enabled: e.target.checked })} />启用</label></div>
          <FormError>{parserError}</FormError>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(parserDelete)}
        onClose={() => setParserDelete(null)}
        onConfirm={deleteParser}
        title="删除解析接口"
        message={`确定删除解析接口「${parserDelete?.name || ''}」吗？使用它的来源会回到外链观看。`}
        confirmText="确认删除"
      />
    </div>
  );
}
