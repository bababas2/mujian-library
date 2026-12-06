import { useState } from 'react';
import Modal from './Modal.jsx';
import { useToast } from '../context/ToastContext.jsx';

export default function ConfirmDialog({ open, onClose, onConfirm, title = '确认删除', message, details, confirmText = '确认删除' }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();

  async function confirm() {
    setLoading(true);
    setError('');
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err.message);
      toast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => !loading && onClose()}
      title={title}
      footer={<>
        <button className="button button-secondary" onClick={onClose} disabled={loading}>取消</button>
        <button className="button button-danger" onClick={confirm} disabled={loading}>{loading ? '处理中…' : confirmText}</button>
      </>}
    >
      <p className="confirm-message">{message}</p>
      {details && <div className="confirm-details">{details}</div>}
      {error && <p className="form-error">{error}</p>}
    </Modal>
  );
}
