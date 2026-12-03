// In-page photo/PDF viewer. Photos never open as their own page: a raw image
// page leaves the job/invoice (back lands on the wrong screen) and iPhone Safari
// opens it in Reader. Back/swipe-back just closes the viewer.
import { useEffect, useState } from 'react';

// history:false for customer pages (invoice, estimate, inspection): adding a
// history entry makes iPhone Safari re-check the page and open it in Reader.
// The admin keeps it so swipe-back closes the photo instead of leaving the job.
export function useDocViewer({ history = true }: { history?: boolean } = {}) {
  const [doc, setDocState] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    function onPop() { setDocState(null); }
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  function open(d: { url: string; name: string }) {
    if (history) window.history.pushState({ gidDocViewer: true }, '');
    setDocState(d);
  }
  function close() {
    // Pop only the entry open() pushed; a second call (× and backdrop both fire) is a no-op.
    if (window.history.state?.gidDocViewer) window.history.back();
    else setDocState(null);
  }
  return { doc, open, close };
}

export function DocViewerModal({ doc, onClose }: { doc: { url: string; name: string } | null; onClose: () => void }) {
  if (!doc) return null;
  const isPdf = /\.pdf(\?|$)/i.test(doc.url);
  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute top-3 right-3 flex gap-2 z-10">
        {isPdf && <a href={doc.url} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
          className="text-gray-300 hover:text-white text-xs font-bold uppercase tracking-wider bg-black/70 px-3 py-2 transition-colors">
          Open Original
        </a>}
        <button onClick={e => { e.stopPropagation(); onClose(); }} aria-label="Close"
          className="text-gray-300 hover:text-white text-xl leading-none bg-black/70 w-9 h-9 flex items-center justify-center transition-colors">×</button>
      </div>
      {isPdf ? (
        <iframe src={doc.url} title={doc.name} className="w-full h-full max-w-4xl bg-white" onClick={e => e.stopPropagation()} />
      ) : (
        <img src={doc.url} alt={doc.name} className="max-w-full max-h-full object-contain" onClick={e => e.stopPropagation()} />
      )}
    </div>
  );
}
