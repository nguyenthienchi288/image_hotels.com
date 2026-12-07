import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Dọn sạch dấu vết chế độ thử nghiệm giao diện cũ trên trình duyệt người dùng nếu từng mở trước đó
try {
  window.localStorage.removeItem('his_ui_experiment_mode_v1');
  window.localStorage.removeItem('ui_experiment_mode');
  window.localStorage.removeItem('hotels_ui_mode');
} catch {
  // Bỏ qua nếu trình duyệt chặn localStorage
}
document.documentElement.removeAttribute('data-ui-mode');
document.documentElement.removeAttribute('data-hide-svgs');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
