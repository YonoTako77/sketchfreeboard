import React, {useCallback, useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {AppMode, detectAppModeFromLocation} from './types/sketchbook';

// Register Service Worker for offline-first PWA support with focus/visibility update checks
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      let lastCheckAt = Date.now();
      const checkForUpdate = () => {
        if (!navigator.onLine) return;
        const now = Date.now();
        if (now - lastCheckAt < 60_000) return;
        lastCheckAt = now;
        void registration.update().catch(() => {
          // Ignore transient offline/network update check errors
        });
      };
      window.addEventListener('focus', checkForUpdate);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });
      window.setInterval(checkForUpdate, 30 * 60_000);
    },
    onRegisterError() {
      // Ignore registration errors in restricted preview frames
    },
  });
}

function RootApp() {
  const [appMode, setAppMode] = useState<AppMode>(() =>
    detectAppModeFromLocation()
  );

  useEffect(() => {
    const syncMode = () => {
      setAppMode(detectAppModeFromLocation());
    };
    window.addEventListener('hashchange', syncMode);
    window.addEventListener('popstate', syncMode);
    return () => {
      window.removeEventListener('hashchange', syncMode);
      window.removeEventListener('popstate', syncMode);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.title =
      appMode === 'sketchbook'
        ? 'ShiroBook — 無限ページ・スケッチブック'
        : 'ShiroBoard — 無限ラクガキ帳';
  }, [appMode]);

  const handleSwitchAppMode = useCallback((nextMode: AppMode) => {
    if (typeof window !== 'undefined') {
      const targetHash = nextMode === 'sketchbook' ? '#/sketchbook' : '#/board';
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
    setAppMode(nextMode);
  }, []);

  return (
    <App
      key={appMode}
      appMode={appMode}
      onSwitchAppMode={handleSwitchAppMode}
    />
  );
}

createRoot(document.getElementById('root')!).render(<RootApp />);
