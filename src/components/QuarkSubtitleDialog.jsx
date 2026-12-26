import { useState } from 'react';
import { api } from '../lib/api.js';
import { Field, FormError } from './Forms.jsx';
import Modal from './Modal.jsx';

export default function QuarkSubtitleDialog({ episodeId, source, onClose, onAdded }) {
  const [url, setUrl] = useState(source?.url || '');
  const [passcode, setPasscode] = useState(source?.extractCode || '');
  const [found, setFound] = useState(null);
  const [fileId, setFileId] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function scan(event) {
    event.preventDefault();
    setBusy('scan');
    setError('');
    setFound(null);
    try {
      const result = await api('/subtitles/quark/scan', { method: 'POST', body: { url: url.trim(), passcode } });
      setFound(result);
      setFileId(result.files[0]?.fid || '');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function add() {
    setBusy('add');
    setError('');
    try {
      const result = await api(`/subtitles/episodes/${episodeId}/quark`, {
        method: 'POST',
        body: { url: url.trim(), passcode, fid: fileId },
      });
      onAdded(result.subtitle);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <Modal open title="识别夸克字幕" description="从夸克分享导入字幕。SUP 最大 64 MB，SRT 和 VTT 最大 20 MB。"
      onClose={() => { if (!busy) onClose(); }}>
      <form className="form-grid" onSubmit={scan}>
        <Field label="夸克分享链接">
          <input type="url" autoFocus required value={url} disabled={Boolean(busy)}
            placeholder="https://pan.quark.cn/s/…"
            onChange={(event) => { setUrl(event.target.value); setPasscode(''); setFound(null); }} />
        </Field>
        <Field label="提取码（如有）">
          <input value={passcode} disabled={Boolean(busy)} maxLength={100}
            onChange={(event) => { setPasscode(event.target.value); setFound(null); }} />
        </Field>
        <div className="button-row">
          <button className="button button-secondary" type="submit" disabled={Boolean(busy) || !url.trim()}>
            {busy === 'scan' ? '正在识别…' : '识别字幕'}
          </button>
        </div>
        {found?.files.length > 0 && (
          <>
            <Field label="字幕文件">
              <select value={fileId} onChange={(event) => setFileId(event.target.value)} disabled={Boolean(busy)}>
                {found.files.map((file) => <option key={file.fid} value={file.fid}>{file.path ? `${file.path} / ` : ''}{file.name}</option>)}
              </select>
            </Field>
            <div className="button-row">
              <button className="button button-primary" type="button" onClick={add} disabled={Boolean(busy) || !fileId}>
                {busy === 'add' ? '正在添加…' : '添加并使用'}
              </button>
            </div>
          </>
        )}
        {found && !found.files.length && <p className="form-hint" role="status">已扫描的目录中没有找到 SRT、VTT 或 SUP 字幕。</p>}
        {found?.truncated && <p className="form-hint">分享目录较多，仅扫描了部分目录。</p>}
        <FormError>{error}</FormError>
      </form>
    </Modal>
  );
}
