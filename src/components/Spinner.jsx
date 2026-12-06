export default function Spinner({ label = '加载中…' }) {
  return <div className="loading-block"><span className="loading-mark" />{label}</div>;
}
