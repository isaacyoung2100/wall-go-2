import { mount } from './ui/controller';

mount();

// 正式版才註冊 service worker：開發時有 HMR，不要讓快取干擾。
// Capacitor 包成 App 時檔案本來就在本機，註冊也無妨。
if (import.meta.env?.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('service worker 註冊失敗', err));
  });
}
