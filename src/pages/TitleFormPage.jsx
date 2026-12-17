import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { ArrowLeft, Save } from 'lucide-react';
import { api } from '../lib/api.js';
import { PageHeading, Field, FormError } from '../components/Forms.jsx';
import Poster from '../components/Poster.jsx';
import { AIRING_LABELS, KIND_LABELS, TITLE_STATUS_OPTIONS } from '../lib/constants.js';
import Spinner from '../components/Spinner.jsx';

const emptyForm = {
  name: '', originalName: '', aliases: '', kind: 'variety', year: '', region: '', language: '',
  genres: '', tags: '', overview: '', posterUrl: '', airingStatus: 'unknown', watchStatus: 'want',
};

export default function TitleFormPage() {
  const { id } = useParams();
  const editing = Boolean(id);
  const navigate = useNavigate();
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(editing);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [doubanUrl, setDoubanUrl] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [doubanRating, setDoubanRating] = useState(null);

  useEffect(() => {
    if (!editing) return;
    api(`/titles/${id}`).then((result) => {
      const title = result.title;
      setForm({
        name: title.name, originalName: title.originalName, aliases: title.aliases, kind: title.kind,
        year: title.year || '', region: title.region, language: title.language,
        genres: title.genres.join('、'), tags: title.tags.join('、'), overview: title.overview,
        posterUrl: title.posterUrl, airingStatus: title.airingStatus, watchStatus: title.personal.watchStatus,
      });
    }).catch((err) => setError(err.message)).finally(() => setLoading(false));
  }, [id, editing]);

  function update(key, value) { setForm((old) => ({ ...old, [key]: value })); }

  async function lookupDouban() {
    const input = doubanUrl.trim();
    if (!input) {
      setLookupError('请先粘贴豆瓣链接或豆瓣条目 ID');
      return;
    }
    setLookupLoading(true);
    setLookupError('');
    try {
      const result = await api(`/lookup/douban?url=${encodeURIComponent(input)}`);
      const recognized = result.title || {};
      setForm((old) => {
        const next = { ...old };
        Object.entries(recognized).forEach(([key, value]) => {
          if (value !== null && value !== undefined && value !== '') next[key] = value;
        });
        return next;
      });
      setDoubanRating(result.doubanRating ?? null);
    } catch (err) {
      setLookupError(err.message);
    } finally {
      setLookupLoading(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    setSaving(true); setError('');
    const body = { ...form, year: form.year || null };
    try {
      const result = editing
        ? await api(`/titles/${id}`, { method: 'PATCH', body })
        : await api('/titles', { method: 'POST', body });
      if (!editing) await api(`/titles/${result.title.id}/personal`, { method: 'PUT', body: { watchStatus: form.watchStatus } });
      navigate(`/titles/${result.title.id}`);
    } catch (err) { setError(err.message); } finally { setSaving(false); }
  }

  if (loading) return <Spinner />;

  return (
    <div className="title-form-page page-enter">
      <Link to={editing ? `/titles/${id}` : '/library'} className="back-link"><ArrowLeft size={16} />{editing ? '返回作品详情' : '返回片库'}</Link>
      <PageHeading eyebrow={editing ? 'EDIT TITLE' : 'NEW ENTRY'} title={editing ? '编辑作品资料' : '收录一部作品'} description="先填写基础信息即可，分集、片源和字幕可以之后逐步补充。" />
      <form className="title-form-layout" onSubmit={submit}>
        <div className="form-card">
          <h2>基础信息</h2>
          <div className="douban-lookup">
            <Field label="豆瓣链接" hint="粘贴豆瓣条目链接或条目 ID，自动填入下方基础信息">
              <div className="douban-lookup-row">
                <input
                  value={doubanUrl}
                  onChange={(e) => setDoubanUrl(e.target.value)}
                  placeholder="https://movie.douban.com/subject/1292052/"
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); lookupDouban(); } }}
                />
                <button type="button" className="button button-secondary" onClick={lookupDouban} disabled={lookupLoading}>{lookupLoading ? '识别中…' : '识别'}</button>
              </div>
            </Field>
            <FormError>{lookupError}</FormError>
            {doubanRating !== null && <p className="form-hint">豆瓣评分 {doubanRating}（仅显示，不会保存）。识别结果已填入表单，请核对后再保存。</p>}
          </div>
          <div className="form-grid">
            <Field label="中文名称" required className="span-2"><input value={form.name} onChange={(e) => update('name', e.target.value)} required maxLength={200} placeholder="例如：某档外国综艺节目" /></Field>
            <Field label="原名"><input value={form.originalName} onChange={(e) => update('originalName', e.target.value)} maxLength={200} /></Field>
            <Field label="别名 / 常用译名"><input value={form.aliases} onChange={(e) => update('aliases', e.target.value)} maxLength={500} /></Field>
            <Field label="作品类型"><select value={form.kind} onChange={(e) => update('kind', e.target.value)}>{Object.entries(KIND_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
            <Field label="年份"><input type="number" min="1888" max="2100" value={form.year} onChange={(e) => update('year', e.target.value)} placeholder="2026" /></Field>
            <Field label="地区"><input value={form.region} onChange={(e) => update('region', e.target.value)} placeholder="例如：日本 / 韩国 / 英国" maxLength={80} /></Field>
            <Field label="语言"><input value={form.language} onChange={(e) => update('language', e.target.value)} placeholder="例如：日语" maxLength={80} /></Field>
            <Field label="类型 / 题材" hint="用逗号分隔"><input value={form.genres} onChange={(e) => update('genres', e.target.value)} placeholder="真人秀, 喜剧, 访谈" /></Field>
            <Field label="标签" hint="用逗号分隔，可用于搜索"><input value={form.tags} onChange={(e) => update('tags', e.target.value)} placeholder="待补档, 字幕组名, 特别篇" /></Field>
            <Field label="连载状态"><select value={form.airingStatus} onChange={(e) => update('airingStatus', e.target.value)}>{Object.entries(AIRING_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
            {!editing && <Field label="我的观看状态"><select value={form.watchStatus} onChange={(e) => update('watchStatus', e.target.value)}>{TITLE_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></Field>}
            <Field label="作品简介" className="span-2"><textarea rows="7" value={form.overview} onChange={(e) => update('overview', e.target.value)} maxLength={10000} placeholder="节目介绍、观看顺序、版本说明…" /></Field>
          </div>
        </div>
        <aside className="form-side">
          <div className="form-card">
            <h2>海报</h2>
            <Poster title={{ name: form.name || '新作品' }} src={form.posterUrl} link={false} size="large" />
            <Field label="海报图片 URL" hint="豆瓣识别后自动填入，也可以粘贴其他公开图片链接"><input type="url" value={form.posterUrl} onChange={(e) => update('posterUrl', e.target.value)} placeholder="https://…" /></Field>
            <p className="form-hint">海报加载失败时会显示文字占位，不影响使用。</p>
          </div>
          <FormError>{error}</FormError>
          <div className="form-submit-bar">
            <Link to={editing ? `/titles/${id}` : '/library'} className="button button-secondary">取消</Link>
            <button className="button button-primary" disabled={saving || !form.name.trim()}><Save size={17} />{saving ? '保存中…' : editing ? '保存修改' : '创建作品'}</button>
          </div>
        </aside>
      </form>
    </div>
  );
}
