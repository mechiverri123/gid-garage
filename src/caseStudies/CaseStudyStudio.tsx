// /jarvis/case-studies (owner, 2026-12-18): pick a finished job, get an AI draft from its
// notes, choose and rotate photos, see the real public page update live, then publish
// (one commit; the site redeploys). Server: functions/jarvis/case-study-data.js.
// Rules: shared/case-study-publish.js (only jobs we fixed, no screenshots, no customer details).
import { useEffect, useMemo, useState } from 'react';
import { CaseStudyPage } from '../ServicePages';
import { CASE_STUDIES, SERVICE_PAGES, type CaseStudy } from '../../shared/site-pages.js';
import { validateCaseStudy, looksLikeScreenshot, slugify } from '../../shared/case-study-publish.js';

type Job = { id: string; date: string; vehicle: string; photos: number; about: string; published: string | null };
type Photo = { key: string; note: string; include: boolean; rot: number; caption: string; w?: number; h?: number; preview?: string; blob?: Blob };
type Draft = Omit<CaseStudy, 'path' | 'canonical' | 'photos'>;
type GalleryPhoto = { id: string; caption: string; score: number; date: string | null; preview: string; hidden: boolean };

const API = '/jarvis/case-study-data';
const call = async (q: string, body?: unknown) => {
  const r = await fetch(body ? API : `${API}?${q}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({ error: `Error ${r.status}` }));
  if (!r.ok || j.error) throw new Error(j.error || `Error ${r.status}`);
  return j;
};
const photoUrl = (key: string) => `/admin-photo-serve?key=${encodeURIComponent(key)}`;
const SERVICE_IDS = SERVICE_PAGES.map(p => p.serviceId);

// Rotate + shrink (1200px long edge) + re-encode. Re-encoding through a canvas drops EXIF/GPS.
async function processPhoto(url: string, rot: number): Promise<Blob> {
  const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not load a photo.')); i.src = url; });
  const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
  const turn = ((rot % 360) + 360) % 360, side = turn === 90 || turn === 270;
  const c = document.createElement('canvas'); c.width = side ? h : w; c.height = side ? w : h;
  const x = c.getContext('2d')!; x.translate(c.width / 2, c.height / 2); x.rotate((turn * Math.PI) / 180); x.drawImage(img, -w / 2, -h / 2, w, h);
  const webp = await new Promise<Blob | null>(r => c.toBlob(r, 'image/webp', 0.8));
  if (webp?.type === 'image/webp') return webp;
  return new Promise<Blob>((r, j) => c.toBlob(b => (b ? r(b) : j(new Error('Could not process a photo.'))), 'image/jpeg', 0.82)); // older iPhones can't make WebP
}
const base64 = (b: Blob) => new Promise<string>((r, j) => { const f = new FileReader(); f.onload = () => r(String(f.result).split(',')[1]); f.onerror = j; f.readAsDataURL(b); });
const ext = (b?: Blob) => (b?.type === 'image/webp' ? 'webp' : 'jpg');

const input = 'w-full bg-neutral-900 border border-neutral-700 text-white text-sm px-3 py-2 outline-none focus:border-red-600';
const btn = 'border border-neutral-600 text-neutral-200 hover:border-red-600 text-xs font-bold uppercase tracking-wider px-3 py-2';

export default function CaseStudyStudio() {
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notFixed, setNotFixed] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [tab, setTab] = useState<'edit' | 'preview'>('edit');
  const [showAll, setShowAll] = useState(false);
  const [gallery, setGallery] = useState<GalleryPhoto[] | null>(null);
  const loadGallery = () => call('action=gallery').then(r => setGallery(r.photos)).catch(() => setGallery([]));
  useEffect(() => { void loadGallery(); }, []);
  async function toggleHidden(p: GalleryPhoto) {
    setGallery(g => g && g.map(x => (x.id === p.id ? { ...x, hidden: !p.hidden } : x)));
    try { await call('', { action: 'gallery-hide', id: p.id, hidden: !p.hidden }); } catch (e) { setError((e as Error).message); void loadGallery(); }
  }
  async function pickNow() {
    setBusy('Looking through new job photos…'); setError(null);
    try { const r = await call('', { action: 'gallery-run' }); setDone(`Homepage photos: ${r.detail}.`); void loadGallery(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  useEffect(() => { document.title = 'Case Studies · GID'; call('action=jobs').then(r => setJobs(r.jobs)).catch(e => setError(e.message)); }, []);

  async function open(id: string) {
    setJobId(id); setDraft(null); setNotFixed(null); setPhotos([]); setError(null); setDone(null); setBusy('Writing a draft from your notes…');
    try {
      const [job, d] = await Promise.all([call(`action=job&id=${encodeURIComponent(id)}`), call('', { action: 'draft', id })]);
      if (!d.draft.fixed) { setNotFixed(d.draft.why); return; }
      const { fixed, photoCaptions = [], ...rest } = d.draft;
      setDraft(rest);
      setPhotos(job.photos.map((p: { key: string; note: string }, i: number) => ({ key: p.key, note: p.note, include: i < 6, rot: 0, caption: photoCaptions[i] || p.note || '' })));
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  // Rotated preview of each included photo (also what gets published).
  useEffect(() => {
    let live = true;
    photos.forEach((p, i) => {
      if (!p.include || p.preview !== undefined) return;
      processPhoto(photoUrl(p.key), p.rot).then(b => live && setPhotos(ps => ps.map((q, j) => (j === i && q.rot === p.rot ? { ...q, blob: b, preview: URL.createObjectURL(b) } : q)))).catch(() => {});
    });
    return () => { live = false; };
  }, [photos]);

  const set = (patch: Partial<Draft>) => setDraft(d => (d ? { ...d, ...patch } : d));
  const edit = (i: number, patch: Partial<Photo>) => setPhotos(ps => ps.map((p, j) => (j === i ? { ...p, ...patch, ...('rot' in patch || 'include' in patch ? { preview: undefined, blob: undefined } : {}) } : p)));
  const move = (i: number, by: number) => setPhotos(ps => { const a = [...ps]; const j = i + by; if (j < 0 || j >= a.length) return ps; [a[i], a[j]] = [a[j], a[i]]; return a; });

  const chosen = photos.filter(p => p.include);
  const study = useMemo(() => draft && ({ ...draft, photos: chosen.map((p, i) => ({ src: `/case/${draft.slug}-${i + 1}.${ext(p.blob)}`, alt: p.caption })) }), [draft, photos]);
  const problems = study ? validateCaseStudy(study, { serviceIds: SERVICE_IDS }).filter(e => !(CASE_STUDIES.some(c => c.slug === study.slug) && /slug/.test(e))) : [];
  const preview: CaseStudy | null = study && { ...study, path: `/case-studies/${study.slug}`, canonical: '', photos: chosen.map((p, i) => ({ src: p.preview || photoUrl(p.key), alt: p.caption || `Photo ${i + 1}` })) };

  async function publish() {
    if (!study || problems.length) return;
    if (CASE_STUDIES.some(c => c.slug === study.slug) && !window.confirm('A case study with this address already exists. Replace it?')) return;
    setBusy('Publishing…'); setError(null);
    try {
      const uploads = [];
      for (const [i, p] of chosen.entries()) {
        const blob = p.blob || await processPhoto(photoUrl(p.key), p.rot);
        const { sha } = await call('', { action: 'blob', data: await base64(blob) });
        uploads.push({ path: `public/case/${study.slug}-${i + 1}.${ext(blob)}`, sha });
      }
      const r = await call('', { action: 'publish', jobId, study: { ...study, photos: uploads.map((u, i) => ({ src: `/${u.path.replace(/^public\//, '')}`, alt: chosen[i].caption })) }, photos: uploads });
      setDone(r.url);
      setJobs(js => js && js.map(j => (j.id === jobId ? { ...j, published: study.slug } : j)));
    } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  async function remove(slug: string) {
    if (!window.confirm(`Take "${slug}" off the website?`)) return;
    setBusy('Removing…'); setError(null);
    try { await call('', { action: 'remove', slug }); setDone(`Removed. The site updates in about 2 minutes.`); } catch (e) { setError((e as Error).message); } finally { setBusy(null); }
  }

  const list = (jobs || []).filter(j => showAll || j.photos >= 3);
  return (
    <div className="min-h-screen bg-neutral-950 text-white">
      <header className="flex items-center justify-between gap-3 px-4 py-3 border-b border-neutral-800">
        <div className="font-black tracking-tight">Case Studies</div>
        <a href="/jarvis" className="text-neutral-400 text-xs hover:text-white">← Jarvis</a>
      </header>
      {error && <div className="m-4 bg-red-950/60 border border-red-800 text-red-300 text-sm px-4 py-3">{error}</div>}
      {busy && <div className="m-4 text-neutral-300 text-sm">{busy}</div>}
      {done && <div className="m-4 bg-green-950/50 border border-green-800 text-green-300 text-sm px-4 py-3">{done.startsWith('http') ? <>Published. It will be live in about 2 minutes: <a className="underline" href={done} target="_blank" rel="noreferrer">{done}</a></> : done}</div>}

      {!jobId && (
        <div className="p-4 max-w-3xl mx-auto">
          <h2 className="text-lg font-bold mb-1">Pick a finished job</h2>
          <p className="text-neutral-400 text-sm mb-4">Only jobs where something was fixed belong here. You'll see a live preview before anything is published.</p>
          {!jobs && !error && <div className="text-neutral-400 text-sm">Loading jobs…</div>}
          <ul className="space-y-2">
            {list.map(j => (
              <li key={j.id}>
                <button onClick={() => open(j.id)} className="w-full text-left bg-neutral-900 border border-neutral-800 hover:border-red-600 px-4 py-3">
                  <div className="flex justify-between gap-3 text-sm"><span className="font-bold">{j.vehicle || 'Vehicle not recorded'}</span><span className="text-neutral-400 shrink-0">{j.date} · {j.photos} photos</span></div>
                  <div className="text-neutral-400 text-xs mt-1 line-clamp-2">{j.about || 'No work notes'}</div>
                  {j.published && <div className="text-green-400 text-xs mt-1">Published: {j.published}</div>}
                </button>
              </li>
            ))}
          </ul>
          {jobs && !showAll && <button onClick={() => setShowAll(true)} className={`${btn} mt-3`}>Show jobs with 1–2 photos too</button>}
          <div className="flex items-center justify-between gap-3 mt-10 mb-1">
            <h2 className="text-lg font-bold">Homepage photos ("From the Garage")</h2>
            <button onClick={pickNow} disabled={!!busy} className={btn}>Pick new photos now</button>
          </div>
          <p className="text-neutral-400 text-sm mb-3">Picked automatically every hour from recent jobs (nothing to do; the button only speeds it up): sharp, upright shots of the work or the vehicle, never a face, readable plate, VIN, screen, house number or street. Hide any you don't want shown.</p>
          {gallery === null ? <div className="text-neutral-400 text-sm">Loading…</div> : gallery.length === 0 ? <div className="text-neutral-400 text-sm">None picked yet. The homepage shows the hand-picked photos until then.</div> : (
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {gallery.map(p => (
                <figure key={p.id} className={`bg-neutral-900 border border-neutral-800 ${p.hidden ? 'opacity-40' : ''}`}>
                  <img src={p.preview} alt={p.caption} loading="lazy" className="w-full aspect-square object-cover" />
                  <figcaption className="px-2 py-1.5 text-[11px] text-neutral-300 truncate">{p.caption}</figcaption>
                  <button onClick={() => toggleHidden(p)} className="w-full border-t border-neutral-800 text-xs font-bold uppercase tracking-wider py-2 text-neutral-200 hover:text-white">{p.hidden ? 'Show' : 'Hide'}</button>
                </figure>
              ))}
            </div>
          )}
          <h2 className="text-lg font-bold mt-10 mb-2">On the website now</h2>
          <ul className="space-y-2">
            {CASE_STUDIES.map(c => (
              <li key={c.slug} className="flex items-center justify-between gap-3 bg-neutral-900 border border-neutral-800 px-4 py-2 text-sm">
                <a href={c.path} target="_blank" rel="noreferrer" className="hover:underline">{c.h1}</a>
                <button onClick={() => remove(c.slug)} className={btn}>Remove</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {jobId && notFixed && (
        <div className="p-4 max-w-3xl mx-auto">
          <div className="bg-neutral-900 border border-neutral-800 px-4 py-3 text-sm">Not a case study: nothing was fixed on this job. <span className="text-neutral-400">({notFixed})</span></div>
          <button onClick={() => setJobId(null)} className={`${btn} mt-3`}>← Back to jobs</button>
        </div>
      )}

      {jobId && draft && study && preview && (
        <>
          <div className="flex gap-2 px-4 pt-3 md:hidden">
            {(['edit', 'preview'] as const).map(t => <button key={t} onClick={() => setTab(t)} className={`${btn} ${tab === t ? 'border-red-600 text-white' : ''}`}>{t === 'edit' ? 'Edit' : 'Live preview'}</button>)}
          </div>
          <div className="md:grid md:grid-cols-[minmax(340px,440px)_1fr]">
            <div className={`${tab === 'edit' ? '' : 'hidden'} md:block p-4 space-y-3 md:border-r border-neutral-800 md:h-[calc(100vh-57px)] md:overflow-y-auto`}>
              <button onClick={() => setJobId(null)} className={btn}>← Jobs</button>
              <label className="block text-xs text-neutral-400">Service page
                <select value={draft.serviceId} onChange={e => set({ serviceId: e.target.value })} className={input}>
                  {SERVICE_PAGES.map(p => <option key={p.serviceId} value={p.serviceId}>{p.label}</option>)}
                </select>
              </label>
              {([['vehicle', 'Vehicle'], ['mileage', 'Mileage'], ['month', 'Month'], ['h1', 'Headline'], ['title', 'Google title (70 max, include Flagstaff)'], ['description', 'Google description (170 max)'], ['slug', 'Page address']] as const).map(([k, label]) => (
                <label key={k} className="block text-xs text-neutral-400">{label}
                  <input value={String(draft[k] ?? '')} onChange={e => set({ [k]: k === 'slug' ? slugify(e.target.value) : e.target.value } as Partial<Draft>)} className={input} />
                </label>
              ))}
              {([['complaint', 'The problem'], ['diagnosis', 'What we found'], ['repair', 'What we did'], ['outcome', 'The result'], ['lesson', 'The takeaway']] as const).map(([k, label]) => (
                <label key={k} className="block text-xs text-neutral-400">{label}
                  <textarea value={draft[k]} onChange={e => set({ [k]: e.target.value } as Partial<Draft>)} rows={3} className={input} />
                </label>
              ))}
              <div className="text-xs text-neutral-400 pt-2">Photos (no screenshots or pictures of text; turn them the right way up)</div>
              <ul className="space-y-2">
                {photos.map((p, i) => {
                  const shot = looksLikeScreenshot({ key: p.key, width: p.w, height: p.h });
                  return (
                    <li key={p.key} className={`flex gap-3 bg-neutral-900 border px-2 py-2 ${p.include ? 'border-neutral-600' : 'border-neutral-800 opacity-60'}`}>
                      <img src={photoUrl(p.key)} alt="" onLoad={e => !p.w && edit(i, { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight, preview: p.preview, blob: p.blob })}
                        className="w-20 h-20 object-cover shrink-0" style={{ transform: `rotate(${p.rot}deg)` }} />
                      <div className="flex-1 min-w-0 space-y-1">
                        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={p.include} onChange={e => edit(i, { include: e.target.checked })} /> Use this photo {shot && <span className="text-yellow-400">· looks like a screenshot</span>}</label>
                        {p.include && <input value={p.caption} onChange={e => edit(i, { caption: e.target.value })} placeholder="Caption" className={input} />}
                        <div className="flex gap-1">
                          <button onClick={() => edit(i, { rot: p.rot - 90 })} className={btn} aria-label="Rotate left">⟲</button>
                          <button onClick={() => edit(i, { rot: p.rot + 90 })} className={btn} aria-label="Rotate right">⟳</button>
                          <button onClick={() => move(i, -1)} className={btn} aria-label="Move up">↑</button>
                          <button onClick={() => move(i, 1)} className={btn} aria-label="Move down">↓</button>
                        </div>
                        {p.note && <div className="text-neutral-500 text-[11px] truncate">Your note: {p.note}</div>}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {problems.length > 0 && <ul className="text-yellow-300 text-xs space-y-1 list-disc pl-4">{problems.map(e => <li key={e}>{e}</li>)}</ul>}
              <button onClick={publish} disabled={!!busy || problems.length > 0} className={`btn-primary w-full py-3 text-sm ${busy || problems.length ? 'opacity-50 cursor-not-allowed' : ''}`}>Publish to the website</button>
            </div>
            <div className={`${tab === 'preview' ? '' : 'hidden'} md:block md:h-[calc(100vh-57px)] md:overflow-y-auto`}>
              <CaseStudyPage cs={preview} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
