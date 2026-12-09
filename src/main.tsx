import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';

// 桌面端原生体验：全局禁用 WebView 浏览器默认右键菜单
document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('找不到 #root 挂载节点');
}

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
