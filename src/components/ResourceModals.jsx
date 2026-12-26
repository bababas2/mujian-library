import { useEffect, useState } from 'react';
import Modal from './Modal.jsx';
import { Field, FormError } from './Forms.jsx';
import { api } from '../lib/api.js';
import { useToast } from '../context/ToastContext.jsx';
import {
  LANGUAGE_LABELS, PLATFORM_LABELS, SOURCE_STATUS, VARIANT_LABELS,
} from '../lib/constants.js';

function useSubmitting() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return { saving, setSaving, error, setError };
}

function ModalFooter({ saving, onClose, submitLabel = '保存', disabled }) {
  return <>
    <button type="button" className="button button-secondary" onClick={onClose} disabled={saving}>取消</button>
    <button type="submit" form="resource-form" className="button button-primary" disabled={saving || disabled}>{saving ? '保存中…' : submitLabel}</button>
  </>;
}

export function EpisodeModal({ open, onClose, episode, titleId, onSaved, defaultSeason = 1 }) {
  const { saving, setSaving, error, setError } = useSubmitting();
  const [form, setForm] = useState({});
  useEffect(() => {
    if (open) setForm({
      seasonNumber: episode?.seasonNumber ?? defaultSeason,
      episodeNumber: episode?.episodeNumber ?? '',
      airDate: episode?.airDate || '',
      title: episode?.title || '',
      duration: episode?.duration || '',
      overview: episode?.overview || '',
    });
  }, [open, episode, defaultSeason]);
  const update = (key, value) => setForm((old) => ({ ...old, [key]: value }));

  async function submit(event) {
    event.preventDefault();
    setSaving(true); setError('');
    try {
      const result = episode
        ? await api(`/titles/episodes/${episode.id}`, { method: 'PATCH', body: form })
        : await api(`/titles/${titleId}/episodes`, { method: 'POST', body: form });
      onSaved(result.episode);
      onClose();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  return <Modal open={open} onClose={onClose} title={episode ? '编辑分集' : '添加分集'} description="剧集可填写集数，综艺可将期号填入同一字段。" footer={<ModalFooter saving={saving} onClose={onClose} submitLabel={episode ? '保存修改' : '添加分集'} />}>
    <form id="resource-form" className="form-grid" onSubmit={submit}>
      <Field label="季号"><input type="number" min="0" max="100" value={form.seasonNumber ?? 1} onChange={(e) => update('seasonNumber', e.target.value)} /></Field>
      <Field label="集数 / 期号" hint="电影可填 1，特别篇可留空"><input type="number" min="0" step="1" value={form.episodeNumber ?? ''} onChange={(e) => update('episodeNumber', e.target.value)} placeholder="例如 8" /></Field>
      <Field label="播出日期"><input type="date" value={form.airDate || ''} onChange={(e) => update('airDate', e.target.value)} /></Field>
      <Field label="时长（分钟）"><input type="number" min="1" max="600" value={form.duration || ''} onChange={(e) => update('duration', e.target.value)} /></Field>
      <Field label="分集标题" className="span-2"><input value={form.title || ''} onChange={(e) => update('title', e.target.value)} maxLength={300} placeholder="例如：嘉宾特辑 / 导演 commentary" /></Field>
      <Field label="分集简介" className="span-2"><textarea rows="4" value={form.overview || ''} onChange={(e) => update('overview', e.target.value)} /></Field>
      <FormError>{error}</FormError>
    </form>
  </Modal>;
}

export function BatchEpisodeModal({ open, onClose, titleId, onSaved }) {
  const { saving, setSaving, error, setError } = useSubmitting();
  const [form, setForm] = useState({ from: 1, to: 12, seasonNumber: 1, airDate: '' });
  async function submit(event) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      const result = await api(`/titles/${titleId}/episodes/batch`, { method: 'POST', body: form });
      onSaved(result.episodes); onClose();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }
  return <Modal open={open} onClose={onClose} title="批量创建分集" description="将自动创建连续集数，并为每集建立默认版本。" footer={<ModalFooter saving={saving} onClose={onClose} submitLabel="创建分集" />}>
    <form id="resource-form" className="form-grid" onSubmit={submit}>
      <Field label="季号"><input type="number" min="1" value={form.seasonNumber} onChange={(e) => setForm({ ...form, seasonNumber: e.target.value })} /></Field>
      <div className="form-grid form-grid-two span-2">
        <Field label="从第几集" required><input type="number" min="1" required value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} /></Field>
        <Field label="到第几集" required><input type="number" min="1" required value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} /></Field>
      </div>
      <Field label="统一播出日期" hint="通常留空，之后逐集补充"><input type="date" value={form.airDate} onChange={(e) => setForm({ ...form, airDate: e.target.value })} /></Field>
      <FormError>{error}</FormError>
    </form>
  </Modal>;
}

export function SourceModal({ open, onClose, source, episode, episodes = [], versions = [], groups = [], onSaved, initialVersionId }) {
  const { saving, setSaving, error, setError } = useSubmitting();
  const { toast } = useToast();
  const [form, setForm] = useState({});
  const [selectedEpisode, setSelectedEpisode] = useState(episode?.id || '');

  useEffect(() => {
    if (!open) return;
    setSelectedEpisode(episode?.id || source?.episodeId || episodes[0]?.id || '');
    setForm({
      versionId: source?.versionId || initialVersionId || '',
      platform: source?.platform || 'bilibili',
      url: source?.url || '',
      extractCode: source?.extractCode || '',
      archivePassword: source?.archivePassword || '',
      status: source?.status || 'unknown',
      quality: source?.quality || '',
      groupName: source?.groupName || '',
      publisher: source?.publisher || '',
      note: source?.note || '',
    });
  }, [open, source, episode, episodes, initialVersionId]);

  const update = (key, value) => setForm((old) => ({ ...old, [key]: value }));
  const episodeVersions = versions.filter((version) => Number(version.episodeId) === Number(selectedEpisode));

  async function submit(event) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      const body = { ...form, versionId: form.versionId || null };
      const result = source
        ? await api(`/sources/${source.id}`, { method: 'PATCH', body })
        : await api(`/sources/episodes/${selectedEpisode}`, { method: 'POST', body });
      toast(source ? '来源信息已更新' : '片源已添加');
      onSaved(result.source); onClose();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  return <Modal open={open} onClose={onClose} title={source ? '编辑片源' : '添加片源'} description="B站、微博和夸克/UC 网盘选择对应平台后可站内解析播放。t.cn 短链会自动识别为微博。" size="large" footer={<ModalFooter saving={saving} onClose={onClose} submitLabel={source ? '保存修改' : '添加片源'} />}>
    <form id="resource-form" className="form-grid" onSubmit={submit}>
      {!source && <Field label="所属分集" required className="span-2">
        <select value={selectedEpisode} onChange={(e) => { setSelectedEpisode(e.target.value); update('versionId', ''); }} required>
          <option value="">选择分集</option>
          {episodes.map((item) => <option key={item.id} value={item.id}>{item.seasonNumber > 1 ? `S${item.seasonNumber} · ` : ''}{item.episodeNumber != null ? `第 ${item.episodeNumber} ${item.titleKind === 'variety' ? '期' : '集'}` : item.title || `分集 #${item.id}`}{item.title ? ` · ${item.title}` : ''}</option>)}
        </select>
      </Field>}
      <Field label="平台"><select value={form.platform || 'bilibili'} onChange={(e) => update('platform', e.target.value)}>{Object.entries(PLATFORM_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="来源状态"><select value={form.status || 'unknown'} onChange={(e) => update('status', e.target.value)}>{Object.entries(SOURCE_STATUS).map(([value, item]) => <option key={value} value={value}>{item.label}</option>)}</select></Field>
      <Field label="链接" required className="span-2"><input type="url" value={form.url || ''} onChange={(e) => update('url', e.target.value)} placeholder="https://…" required /></Field>
      <Field label="提取码"><input value={form.extractCode || ''} onChange={(e) => update('extractCode', e.target.value)} maxLength={120} placeholder="例如 abcd" autoComplete="off" /></Field>
      <Field label="解压密码"><input value={form.archivePassword || ''} onChange={(e) => update('archivePassword', e.target.value)} maxLength={120} autoComplete="off" /></Field>
      <Field label="所属片源版本" hint="不同版本的字幕时间轴可能不同"><select value={form.versionId || ''} onChange={(e) => update('versionId', e.target.value)}><option value="">未指定版本</option>{episodeVersions.map((version) => <option key={version.id} value={version.id}>{version.name}{version.quality ? ` · ${version.quality}` : ''}</option>)}</select></Field>
      <Field label="清晰度"><input value={form.quality || ''} onChange={(e) => update('quality', e.target.value)} placeholder="例如 1080P / WEB-DL" maxLength={80} /></Field>
      <Field label="字幕组 / 发布者" list="group-options"><input value={form.groupName || ''} onChange={(e) => update('groupName', e.target.value)} placeholder="输入名称，可直接新建" maxLength={120} /><datalist id="group-options">{groups.map((group) => <option key={group.id} value={group.name} />)}</datalist></Field>
      <Field label="发布者主页 / 账号" hint="可选，便于追溯发布者"><input value={form.publisher || ''} onChange={(e) => update('publisher', e.target.value)} maxLength={120} /></Field>
      <Field label="备注" className="span-2"><textarea rows="3" value={form.note || ''} onChange={(e) => update('note', e.target.value)} placeholder="备用账号、失效说明、链接适用范围…" /></Field>
      <FormError>{error}</FormError>
    </form>
  </Modal>;
}

export function SubtitleModal({ open, onClose, subtitle, episode, episodes = [], versions = [], groups = [], onSaved }) {
  const { saving, setSaving, error, setError } = useSubmitting();
  const { toast } = useToast();
  const [form, setForm] = useState({});
  const [file, setFile] = useState(null);
  const [selectedEpisode, setSelectedEpisode] = useState('');
  const [embedded, setEmbedded] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelectedEpisode(episode?.id || subtitle?.episodeId || episodes[0]?.id || '');
    setEmbedded(Boolean(subtitle?.isEmbedded));
    setFile(null);
    setForm({
      versionId: subtitle?.versionId || '',
      groupName: subtitle?.groupName || '',
      language: subtitle?.language || 'zh-CN',
      variant: subtitle?.variant || 'simplified',
      note: subtitle?.note || '',
      isDefault: subtitle?.isDefault || false,
    });
  }, [open, subtitle, episode, episodes]);

  const update = (key, value) => setForm((old) => ({ ...old, [key]: value }));
  const episodeVersions = versions.filter((version) => Number(version.episodeId) === Number(selectedEpisode));

  async function submit(event) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      if (subtitle) {
        const result = await api(`/subtitles/${subtitle.id}`, { method: 'PATCH', body: form });
        toast('字幕信息已更新'); onSaved(result.subtitle);
      } else {
        const data = new FormData();
        Object.entries(form).forEach(([key, value]) => data.append(key, value));
        data.append('isEmbedded', String(embedded));
        if (file) data.append('file', file);
        const result = await api(`/subtitles/episodes/${selectedEpisode}`, { method: 'POST', body: data });
        toast('字幕已添加'); onSaved(result.subtitle);
      }
      onClose();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  return <Modal open={open} onClose={onClose} title={subtitle ? '编辑字幕信息' : '添加字幕'} description="站内播放支持 SRT、VTT 和 SUP（PGS）。ASS 和 SSA 可保存并下载。" size="large" footer={<ModalFooter saving={saving} onClose={onClose} submitLabel={subtitle ? '保存修改' : '添加字幕'} disabled={!subtitle && !embedded && !file} />}>
    <form id="resource-form" className="form-grid" onSubmit={submit}>
      {!subtitle && <Field label="所属分集" required className="span-2"><select value={selectedEpisode} onChange={(e) => { setSelectedEpisode(e.target.value); update('versionId', ''); }} required><option value="">选择分集</option>{episodes.map((item) => <option key={item.id} value={item.id}>{item.episodeNumber != null ? `第 ${item.episodeNumber} ${item.titleKind === 'variety' ? '期' : '集'}` : item.title || `分集 #${item.id}`}{item.title ? ` · ${item.title}` : ''}</option>)}</select></Field>}
      {!subtitle && <div className="span-2 checkbox-row"><label><input type="checkbox" checked={embedded} onChange={(e) => setEmbedded(e.target.checked)} />这是内嵌字幕，只记录信息，不上传文件</label></div>}
      {!subtitle && !embedded && <Field label="字幕文件" required hint="SUP 最大 64 MB，其余字幕格式最大 20 MB" className="span-2">
        <input type="file" accept=".srt,.vtt,.sup,.ass,.ssa,.sub" required={!embedded} onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </Field>}
      <Field label="字幕组" list="subtitle-group-options"><input value={form.groupName || ''} onChange={(e) => update('groupName', e.target.value)} placeholder="例如：某字幕组" /><datalist id="subtitle-group-options">{groups.map((group) => <option key={group.id} value={group.name} />)}</datalist></Field>
      <Field label="适用片源版本"><select value={form.versionId || ''} onChange={(e) => update('versionId', e.target.value)}><option value="">未指定版本</option>{episodeVersions.map((version) => <option key={version.id} value={version.id}>{version.name}{version.quality ? ` · ${version.quality}` : ''}</option>)}</select></Field>
      <Field label="字幕语言"><select value={form.language || 'zh-CN'} onChange={(e) => update('language', e.target.value)}>{Object.entries(LANGUAGE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="简繁"><select value={form.variant || 'unknown'} onChange={(e) => update('variant', e.target.value)}>{Object.entries(VARIANT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
      <Field label="备注" className="span-2"><textarea rows="3" value={form.note || ''} onChange={(e) => update('note', e.target.value)} placeholder="例如：仅适用于 WEB-DL 版；时间轴已修正" /></Field>
      <div className="span-2 checkbox-row"><label><input type="checkbox" checked={Boolean(form.isDefault)} onChange={(e) => update('isDefault', e.target.checked)} />设为该版本的默认字幕</label></div>
      <FormError>{error}</FormError>
    </form>
  </Modal>;
}

export function VersionModal({ open, onClose, episode, version, onSaved }) {
  const { saving, setSaving, error, setError } = useSubmitting();
  const [form, setForm] = useState({ name: '', quality: '', note: '' });
  useEffect(() => {
    if (open) setForm({ name: version?.name || '', quality: version?.quality || '', note: version?.note || '' });
  }, [open, version]);
  async function submit(event) {
    event.preventDefault(); setSaving(true); setError('');
    try {
      const result = version
        ? await api(`/titles/versions/${version.id}`, { method: 'PATCH', body: form })
        : await api(`/titles/episodes/${episode.id}/versions`, { method: 'POST', body: form });
      onSaved(result.version); onClose();
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }
  return <Modal open={open} onClose={onClose} title={version ? '编辑片源版本' : '添加片源版本'} description="例如：字幕组内嵌版、WEB-DL、BD 修复版。" footer={<ModalFooter saving={saving} onClose={onClose} />}>
    <form id="resource-form" className="form-grid" onSubmit={submit}>
      <Field label="版本名称" required><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="例如：BD 1080P 修复版" /></Field>
      <Field label="清晰度 / 规格"><input value={form.quality} onChange={(e) => setForm({ ...form, quality: e.target.value })} placeholder="1080P / WEB-DL" /></Field>
      <Field label="版本说明" className="span-2"><textarea rows="3" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
      <FormError>{error}</FormError>
    </form>
  </Modal>;
}
