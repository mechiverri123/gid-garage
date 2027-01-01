import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './ErrorBoundary';
import './index.css';
import { startPointerFx } from './fx';

// Magnetic Book buttons and the service-card spotlight (mouse only; src/fx.tsx).
startPointerFx();

// After a deploy, a page that was already open still points at the old code
// files, which no longer exist, so anything it loads on demand (a tab, a panel,
// a page) fails. Reload once to pick up the new version instead of breaking.
// The timestamp guard stops a reload loop if the files are really missing.
window.addEventListener('vite:preloadError', e => {
  try {
    const last = Number(sessionStorage.getItem('gid-stale-reload') || 0);
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem('gid-stale-reload', String(Date.now()));
  } catch { return; } // storage blocked: the error screen's Reload button still works
  e.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
