import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { copyText } from '../lib/api.js';
import { useToast } from '../context/ToastContext.jsx';

export default function CopyButton({ value, label = '复制', className = 'button button-ghost button-small', message }) {
  const [copied, setCopied] = useState(false);
  const { toast } = useToast();
  async function handleCopy() {
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      toast(message || `已复制${label === '复制' ? '内容' : label}`);
      setTimeout(() => setCopied(false), 1600);
    } else {
      toast('复制失败，请手动选择文本复制', 'error');
    }
  }
  return (
    <button type="button" className={className} onClick={handleCopy} disabled={!value} title={`复制${label}`}>
      {copied ? <Check size={15} /> : <Copy size={15} />}{label && <span>{copied ? '已复制' : label}</span>}
    </button>
  );
}
