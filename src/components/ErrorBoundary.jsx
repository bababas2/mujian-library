import { Component } from 'react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('页面渲染失败:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="full-page-error">
          <p className="eyebrow">SOMETHING WENT WRONG</p>
          <h1>这一幕出了点问题</h1>
          <p>页面数据可能不完整。请刷新重试，或返回片库。</p>
          <div className="button-row">
            <button className="button button-secondary" onClick={() => window.location.reload()}>刷新页面</button>
            <button className="button button-primary" onClick={() => { window.location.href = '/library'; }}>返回片库</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
