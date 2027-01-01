// /jarvis/phone: the live phone call, line by line (owner, 2026-12-13). Under /jarvis so Access protects it.
// Data: GET /jarvis/live-call (functions/jarvis/live-call.js), written by Josh as each line is said.
import { useEffect, useRef, useState } from 'react';

type Line = { role: 'caller' | 'josh' | 'event'; text: string; at: string };
type Call = { room: string; phone: string; started: string; ended: string | null; join?: string; listen?: string; lines: Line[] };

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/Phoenix', hour: 'numeric', minute: '2-digit' });
const phone = (p: string) => { const d = p.replace(/\D/g, '').slice(-10); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p || 'Unknown number'; };
const length = (from: string, to: number) => { const s = Math.max(0, Math.round((to - new Date(from).getTime()) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export default function LiveCall() {
  const [call, setCall] = useState<Call | null>(null);
  const [live, setLive] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  const [joining, setJoining] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const count = useRef(0);

  useEffect(() => {
    document.title = 'Josh — live call';
    let stop = false; let timer = 0;
    const poll = async () => {
      try {
        const r = await fetch('/jarvis/live-call', { cache: 'no-store', credentials: 'same-origin' });
        if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'Signed out. Reload the page to sign in again.' : `Couldn't load (${r.status}).`);
        const j = await r.json();
        setCall(j.call); setLive(j.live); setError('');
      } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
      if (!stop) timer = window.setTimeout(poll, document.hidden ? 5000 : 500);
    };
    poll();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { stop = true; clearTimeout(timer); clearInterval(tick); };
  }, []);

  useEffect(() => {
    const n = call?.lines.length || 0;
    if (n > count.current) end.current?.scrollIntoView({ behavior: 'smooth' });
    count.current = n;
  }, [call]);

  // Talking bars (owner, 2026-12-31): this page has no audio, only the transcript, so the bars
  // move while the newest spoken line is under 4 s old and say whose it was. Never a fake waveform.
  const spoken = call?.lines.filter(l => l.role !== 'event').slice(-1)[0];
  const talking = live && spoken && now - new Date(spoken.at).getTime() < 4000 ? spoken.role : null;

  return (
    <div style={{ minHeight: '100vh', background: '#0f0f0f', color: '#eee', font: '16px system-ui, sans-serif', display: 'flex', flexDirection: 'column' }}>
      <header style={{ position: 'sticky', top: 0, background: '#161616', borderBottom: '1px solid #2a2a2a', padding: '12px 16px', zIndex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ width: 10, height: 10, borderRadius: 5, background: live ? '#22c55e' : '#555', boxShadow: live ? '0 0 8px #22c55e' : 'none', flex: 'none' }} />
          <strong style={{ fontSize: 17 }}>{live ? 'Live call' : call ? 'Last call' : 'No calls yet'}</strong>
          {live && <span className="lc-bars" data-on={talking || undefined} aria-live="polite" style={{ color: talking === 'josh' ? '#f87171' : '#a3a3a3' }}>
            <i /><i /><i /><i /><span>{talking === 'josh' ? 'Josh talking' : talking ? 'Caller talking' : ''}</span>
          </span>}
          {call && <span style={{ marginLeft: 'auto', color: '#aaa', fontSize: 14 }}>{live ? length(call.started, now) : `${time(call.started)}${call.ended ? ` · ${length(call.started, new Date(call.ended).getTime())}` : ''}`}</span>}
        </div>
        {call && <div style={{ color: '#aaa', fontSize: 14, marginTop: 4 }}>{phone(call.phone)}{!live && ' · No call right now'}</div>}
        {error && <div style={{ color: '#f87171', fontSize: 14, marginTop: 4 }}>{error}</div>}
        {live && call && (
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            {(['listen', 'join'] as const).map(kind => {
              const done = kind === 'join' ? !!call.join : !!call.listen;
              return (
                <button key={kind}
                  disabled={done}
                  onClick={async () => {
                    setJoining('Asking Josh to ring your cell…');
                    const r = await fetch('/jarvis/live-call', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: call.room, kind }) }).catch(() => null);
                    setJoining(!r?.ok ? "Couldn't reach Josh. Text \"jump in\" on Telegram instead."
                      : kind === 'listen' ? (call.listen || call.join ? '' : "Your cell will ring. Just answer: you'll hear the call, and nobody can hear you.")
                      : call.listen ? "No new ring: you're already on the line. Josh says he's handing it to you, then they can hear you." : 'Your cell will ring in a few seconds. Answer and press 1 to join.');
                  }}
                  style={{ flex: 1, padding: '12px 0', fontSize: 16, fontWeight: 600, border: 0, borderRadius: 10, color: '#fff', background: done ? '#3f3f46' : kind === 'join' ? '#16a34a' : '#2563eb' }}>
                  {kind === 'listen' ? (done ? 'Listening' : 'Listen (muted)') : (done ? (call.listen ? 'Talking' : 'Jump in requested') : call.listen ? 'Talk now (unmute)' : 'Jump in')}
                </button>
              );
            })}
          </div>
        )}
        {joining && <div style={{ color: '#aaa', fontSize: 14, marginTop: 6 }}>{joining}</div>}
      </header>
      <main style={{ flex: 1, padding: '12px 12px 24px', display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 720, width: '100%', margin: '0 auto', boxSizing: 'border-box' }}>
        {!call && !error && <p style={{ color: '#888', textAlign: 'center', marginTop: 40 }}>When Josh picks up a call, it shows up here as it happens.</p>}
        {call?.lines.map((l, i) => l.role === 'event'
          ? <div key={i} className="lc-in" style={{ alignSelf: 'center', color: '#fbbf24', fontSize: 13, padding: '2px 8px' }}>{l.text} · {time(l.at)}</div>
          : <div key={i} className="lc-in" style={{ alignSelf: l.role === 'caller' ? 'flex-start' : 'flex-end', maxWidth: '85%' }}>
              <div style={{ fontSize: 12, color: '#888', margin: l.role === 'caller' ? '0 0 2px 4px' : '0 4px 2px 0', textAlign: l.role === 'caller' ? 'left' : 'right' }}>{l.role === 'josh' ? 'Josh' : 'Caller'}</div>
              <div style={{ background: l.role === 'caller' ? '#262626' : '#b91c1c', borderRadius: 14, padding: '8px 12px', lineHeight: 1.4, overflowWrap: 'anywhere' }}>{l.text}</div>
            </div>)}
        <div ref={end} />
      </main>
    </div>
  );
}
