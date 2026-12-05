import React, {useCallback, useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {AppMode, detectAppModeFromLocation} from './types/sketchbook';

// Register Service Worker for offline-first PWA support
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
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
