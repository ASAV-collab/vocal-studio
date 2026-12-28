// Vocal Booth: UI for the song library and the studio.
import { Engine, KEYS, SCALE_NAMES, defaultFx, PRESETS, mergeFx, REVERB_TYPES, DELAY_DIVS, songEnd, dbToGain, tuneLatency } from './engine.js';
import * as store from './store.js';
import { encodeWav, encodeMp3 } from './wav.js';

const APP_V = 1;
const $ = id => document.getElementById(id);
const engine = new Engine();
const COLORS = ['#ff8a5b', '#5bc0eb', '#9bd36a', '#f2c14e', '#c792ea', '#ff6f91', '#4ecdc4', '#e0a96d'];
const ROW_H = 84;
const S = { p: null, sel: { track: null, clip: null }, pps: 60, left: 0, snap: true, undo: [], redo: [], snap0: '', tab: 'track', panelOpen: !matchMedia('(max-width:760px)').matches, saveT: null, dirty: true, inPeak: 0, clipHold: 0 };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = store.uid;

// ---------- settings (this device only) ----------
function loadSettings() {
  try { Object.assign(engine.settings, JSON.parse(localStorage.getItem('vb-settings') || '{}')); } catch {}
  if (engine.settings.pps) S.pps = engine.settings.pps;
}
function saveSettings() {
  engine.settings.pps = S.pps;
  try { localStorage.setItem('vb-settings', JSON.stringify(engine.settings)); } catch {}
}

// ---------- formatting ----------
const fmtDb = v => v <= -60 ? '−∞' : (v > 0 ? '+' : '') + (+v).toFixed(1) + ' dB';
const fmtHz = v => v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 0 : 1) + ' kHz' : Math.round(v) + ' Hz';
const fmtMs = v => Math.round(v) + ' ms';
const fmtPct = v => Math.round(v * 100) + '%';
const fmtPan = v => Math.abs(v) < 0.01 ? 'Center' : (v < 0 ? 'Left ' : 'Right ') + Math.round(Math.abs(v) * 100);
function fmtTime(sec) { sec = Math.max(0, sec); const m = Math.floor(sec / 60), s = sec - m * 60; return m + ':' + (s < 10 ? '0' : '') + s.toFixed(1); }
function barsBeats(sec) {
  const p = S.p, beat = 60 / p.bpm, bpb = p.beats || 4;
  const b = Math.floor(Math.max(0, sec) / beat + 1e-6);
  return (Math.floor(b / bpb) + 1) + '.' + (b % bpb + 1);
}
function fmtSize(b) { return b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(0.1, b / 1e6).toFixed(1) + ' MB'; }
function fmtDate(t) { try { return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return ''; } }
function safeName(s) { return (s || 'song').replace(/[\\/:*?"<>|]+/g, '').trim().slice(0, 80) || 'song'; }

// ---------- modal / toast ----------
function modal(html, setup) {
  const box = $('modalBody');
  box.innerHTML = html; $('modal').hidden = false;
  return new Promise(res => {
    const close = v => { $('modal').hidden = true; box.innerHTML = ''; res(v); };
    setup?.(box, close);
  });
}
function confirmBox(title, text, ok = 'OK', danger = false) {
  return modal(`<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="acts"><button data-v="0">Cancel</button><button data-v="1" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button></div>`,
    (b, close) => b.querySelectorAll('[data-v]').forEach(x => x.onclick = () => close(x.dataset.v === '1')));
}
function promptBox(title, value) {
  return modal(`<h3>${esc(title)}</h3><input type="text" id="pIn" maxlength="60" value="${esc(value)}"><div class="acts"><button data-v="0">Cancel</button><button data-v="1" class="primary">Save</button></div>`,
    (b, close) => {
      const i = b.querySelector('#pIn'); i.focus(); i.select();
      i.onkeydown = e => { if (e.key === 'Enter') close(i.value.trim() || null); };
      b.querySelectorAll('[data-v]').forEach(x => x.onclick = () => close(x.dataset.v === '1' ? (i.value.trim() || null) : null));
    });
}
let toastT;
function toast(msg, ms = 2800) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------- project model ----------
function newTrack(type, name, i) {
  return { id: uid(), name, type, color: COLORS[i % COLORS.length], vol: type === 'beat' ? -3 : 0, pan: 0, mute: false, solo: false, sends: { reverb: type === 'vocal' ? 0.15 : 0, delay: 0 }, fx: defaultFx(type), clips: [] };
}
function newProject(name = 'New song') {
  return {
    id: uid(), name, v: 1, bpm: 90, beats: 4, key: 0, scale: 'minor', metronome: true, countIn: 1, punch: false, monitor: false,
    loop: { on: false, start: 0, end: 0 }, armed: null, takeCount: 0,
    master: { vol: 0, limiter: true, reverb: { type: 'plate', decay: 2.2, pre: 20, level: 0.8 }, delay: { div: '1/8d', feedback: 0.3, level: 0.6 } },
    tracks: [newTrack('vocal', 'Vocal 1', 0)], created: Date.now(), updated: Date.now(),
  };
}
function migrate(p) {
  const d = newProject();
  for (const k of Object.keys(d)) if (p[k] === undefined) p[k] = d[k];
  p.master = mergeFx(structuredClone(d.master), p.master || {});
  for (const t of p.tracks) {
    t.fx = mergeFx(defaultFx(t.type), t.fx || {});
    t.sends = t.sends || { reverb: 0, delay: 0 };
    t.clips = t.clips || [];
  }
  return p;
}
const curTrack = () => S.p?.tracks.find(t => t.id === S.sel.track) || null;
const curClip = () => { const t = curTrack(); return t ? t.clips.find(c => c.id === S.sel.clip) || null : null; };
const loopValid = () => S.p.loop.end - S.p.loop.start > 0.1;

// ---------- undo / save ----------
function commit() {
  const now = JSON.stringify(S.p);
  if (now !== S.snap0) { S.undo.push(S.snap0); if (S.undo.length > 80) S.undo.shift(); S.redo = []; S.snap0 = now; }
  scheduleSave(); updateUndo();
}
function scheduleSave() { clearTimeout(S.saveT); S.saveT = setTimeout(saveNow, 700); }
async function saveNow() {
  clearTimeout(S.saveT);
  if (!S.p) return;
  S.p.updated = Date.now();
  try { await store.saveProject(S.p); } catch (e) { toast('Could not save: ' + (e.message || e)); }
}
function updateUndo() { $('undoBtn').disabled = !S.undo.length; $('redoBtn').disabled = !S.redo.length; }
function applySnap() {
  const pos = engine.pos;
  S.p = JSON.parse(S.snap0); engine.p = S.p; engine.sync(true); engine.pos = pos;
  if (!curTrack()) S.sel.track = S.p.tracks[0]?.id || null;
  if (!curClip()) S.sel.clip = null;
  renderStudio(); scheduleSave();
}
function undo() { if (!S.undo.length || engine.recording) return; engine.stop(); S.redo.push(S.snap0); S.snap0 = S.undo.pop(); applySnap(); }
function redo() { if (!S.redo.length || engine.recording) return; engine.stop(); S.undo.push(S.snap0); S.snap0 = S.redo.pop(); applySnap(); }

// ---------- library ----------
async function showLibrary() {
  if (engine.recording) await finishRecording();
  engine.stop();
  engine.setMonitor(false);
  engine.closeMic();
  await saveNow();
  S.p = null;
  $('studio').hidden = true; $('library').hidden = false;
  renderLibrary();
}
async function renderLibrary() {
  const list = await store.listProjects();
  const el = $('songList');
  if (!list.length) el.innerHTML = '<p class="empty-lib">No songs yet. Start a new song, import your beat and record.</p>';
  else el.innerHTML = list.map(p => {
    const len = songEnd(p), n = p.tracks.length;
    return `<div class="song" data-id="${esc(p.id)}">
      <h3 data-a="open">${esc(p.name)}</h3>
      <div class="meta">${fmtTime(len).replace(/\.\d$/, '')} long · ${n} track${n === 1 ? '' : 's'} · ${p.bpm} BPM · ${esc(KEYS[p.key])} ${esc(SCALE_NAMES[p.scale] || '')}<br>Changed ${esc(fmtDate(p.updated))}</div>
      <div class="acts"><button class="primary" data-a="open">Open</button><button data-a="rename">Rename</button><button data-a="dup">Duplicate</button><button data-a="backup" title="Save a backup file to this device">Back up</button><button class="danger" data-a="del">Delete</button></div>
    </div>`;
  }).join('');
  const info = await store.storageInfo();
  const n = $('storageNote');
  n.innerHTML = `Songs use ${fmtSize(info.usage)} of space in this browser on this device.` +
    (info.persisted ? ' This browser is set to keep them.' : ' The browser may clear site data if the device runs very low on space. <button id="persistBtn">Keep my songs</button>') +
    '<br>Use Back up to save a song as a file you can restore later or move to another device.';
  $('persistBtn')?.addEventListener('click', async () => { const ok = await store.askPersist(); toast(ok ? 'Your browser will keep your songs.' : 'Your browser did not allow it. Back up songs you care about.'); renderLibrary(); });
}
$('songList').addEventListener('click', async e => {
  const a = e.target.closest('[data-a]'); if (!a) return;
  const id = e.target.closest('.song').dataset.id;
  const act = a.dataset.a;
  if (act === 'open') openProject(id);
  if (act === 'rename') { const p = await store.getProject(id); const n = await promptBox('Rename song', p.name); if (n) { p.name = n; await store.saveProject(p); renderLibrary(); } }
  if (act === 'del') { const p = await store.getProject(id); if (await confirmBox('Delete this song?', `"${p.name}" and all its recordings will be removed from this device. This can't be undone.`, 'Delete', true)) { await store.deleteProject(id); renderLibrary(); } }
  if (act === 'dup') { await duplicateProject(id); renderLibrary(); }
  if (act === 'backup') backupProject(id);
});
$('newSong').onclick = async () => {
  const p = newProject('Song ' + ((await store.listProjects()).length + 1));
  await store.saveProject(p);
  openProject(p.id);
};
$('restoreFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await restoreBackup(f); };

async function duplicateProject(id) {
  const p = await store.getProject(id);
  const map = new Map();
  const q = structuredClone(p); q.id = uid(); q.name = p.name + ' copy'; q.created = q.updated = Date.now();
  for (const t of q.tracks) { t.id = uid(); for (const c of t.clips) { if (!map.has(c.audioId)) map.set(c.audioId, uid()); c.audioId = map.get(c.audioId); c.id = uid(); } }
  q.armed = null;
  for (const [old, nu] of map) { const a = await store.getAudio(old); if (a) await store.putAudio({ ...a, id: nu, projectId: q.id }); }
  await store.saveProject(q);
}
async function backupProject(id) {
  const p = await store.getProject(id);
  const ids = [...new Set(p.tracks.flatMap(t => t.clips.map(c => c.audioId)))];
  const audios = [];
  for (const a of ids) { const r = await store.getAudio(a); if (r) audios.push(r); }
  const head = new TextEncoder().encode(JSON.stringify({ format: 'vocal-booth', v: 1, project: p, audios: audios.map(a => ({ id: a.id, sr: a.sr, lens: a.channels.map(c => c.length) })) }));
  const magic = new TextEncoder().encode('VBOOTH01');
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length, true);
  const parts = [magic, len, head];
  for (const a of audios) for (const c of a.channels) parts.push(new Uint8Array(c.buffer, c.byteOffset, c.byteLength));
  download(new Blob(parts, { type: 'application/octet-stream' }), safeName(p.name) + '.booth');
  toast('Backup saved to this device.');
}
async function restoreBackup(file) {
  try {
    const buf = await file.arrayBuffer();
    if (new TextDecoder().decode(buf.slice(0, 8)) !== 'VBOOTH01') throw new Error('not a Vocal Booth backup');
    const hl = new DataView(buf, 8, 4).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(buf.slice(12, 12 + hl)));
    let off = 12 + hl;
    const p = migrate(head.project); p.id = uid(); p.armed = null; p.updated = Date.now();
    const map = new Map();
    for (const a of head.audios) {
      const nu = uid(); map.set(a.id, nu);
      const channels = a.lens.map(n => { const c = new Float32Array(buf.slice(off, off + n * 4)); off += n * 4; return c; });
      await store.putAudio({ id: nu, projectId: p.id, sr: a.sr, channels });
    }
    for (const t of p.tracks) for (const c of t.clips) c.audioId = map.get(c.audioId) || c.audioId;
    await store.saveProject(p);
    toast(`Restored "${p.name}".`);
    renderLibrary();
  } catch (e) { toast('Could not restore: ' + (e.message || e)); }
}

// ---------- studio ----------
async function openProject(id) {
  const p = await store.getProject(id);
  if (!p) return;
  migrate(p);
  S.p = p; S.undo = []; S.redo = []; S.snap0 = JSON.stringify(p);
  S.sel = { track: p.tracks[0]?.id || null, clip: null };
  S.left = 0;
  $('library').hidden = true; $('studio').hidden = false;
  try { await engine.init(); } catch (e) { toast('Audio could not start: ' + (e.message || e)); }
  engine.setProject(p);
  engine.setArmed(p.armed);
  await engine.preload(p);
  renderStudio();
  // remove recordings no longer used by this song (from undone takes)
  try {
    const used = new Set(p.tracks.flatMap(t => t.clips.map(c => c.audioId)));
    const all = await store.audioIdsFor(p.id);
    await store.deleteAudio(all.filter(a => !used.has(a)));
  } catch {}
}

function renderStudio() {
  const p = S.p;
  $('songName').value = p.name;
  $('bpm').value = p.bpm;
  $('keySel').value = p.key; $('scaleSel').value = p.scale;
  $('countSel').value = p.countIn;
  renderHeads(); sizeCanvases(); renderTabs(); renderPanel(); updateButtons(); updateUndo();
  $('emptyHint').hidden = p.tracks.some(t => t.clips.length);
  S.dirty = true;
}
function updateButtons() {
  const p = S.p; if (!p) return;
  $('playBtn').classList.toggle('on', engine.playing && !engine.recording);
  $('playBtn').innerHTML = engine.playing ? '&#9632;' : '&#9654;';
  $('playBtn').setAttribute('aria-label', engine.playing ? 'Stop' : 'Play');
  $('recBtn').classList.toggle('on', engine.recording);
  $('metBtn').setAttribute('aria-pressed', p.metronome);
  $('loopBtn').setAttribute('aria-pressed', p.loop.on);
  $('punchBtn').setAttribute('aria-pressed', p.punch);
  $('monBtn').setAttribute('aria-pressed', p.monitor);
  $('snapBtn').setAttribute('aria-pressed', S.snap);
  const c = curClip();
  $('splitBtn').disabled = !curTrack(); $('dupBtn').disabled = !c; $('delBtn').disabled = !c;
}

function renderHeads() {
  const p = S.p;
  $('heads').innerHTML = p.tracks.map(t => {
    const fx = t.fx, on = [];
    if (t.type === 'vocal' && fx.tune.on) on.push('Tune');
    if (fx.eq.on) on.push('EQ');
    if (fx.comp.on) on.push('Comp');
    return `<div class="head ${t.id === S.sel.track ? 'sel' : ''}" data-id="${t.id}">
      <i class="bar" style="background:${t.color}"></i>
      <div class="nm"><input value="${esc(t.name)}" data-a="name" aria-label="Track name" maxlength="30"></div>
      <div class="tag">${t.type === 'beat' ? 'Beat' : 'Vocal'}${on.length ? ' · ' + on.join(' · ') : ''}</div>
      <div class="btns">${t.type === 'vocal' ? `<button class="arm" data-a="arm" aria-pressed="${p.armed === t.id}" title="Record on this track">R</button>` : ''}<button class="mute" data-a="mute" aria-pressed="${t.mute}" title="Mute">M</button><button class="solo" data-a="solo" aria-pressed="${t.solo}" title="Solo">S</button><span class="vol"><input type="range" min="-60" max="6" step="0.5" value="${t.vol}" data-a="vol" aria-label="Volume"></span></div>
      <div class="meter"><i></i></div>
    </div>`;
  }).join('') + `<div style="height:120px"></div>`;
}
$('heads').addEventListener('click', e => {
  const h = e.target.closest('.head'); if (!h) return;
  const t = S.p.tracks.find(x => x.id === h.dataset.id); if (!t) return;
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (a === 'arm') { if (engine.recording) return; S.p.armed = S.p.armed === t.id ? null : t.id; engine.setArmed(S.p.armed); commit(); }
  else if (a === 'mute') { t.mute = !t.mute; engine.sync(); commit(); }
  else if (a === 'solo') { t.solo = !t.solo; engine.sync(); commit(); }
  if (S.sel.track !== t.id) { S.sel = { track: t.id, clip: null }; renderTabs(); renderPanel(); }
  renderHeads(); S.dirty = true; updateButtons();
});
$('heads').addEventListener('input', e => {
  const h = e.target.closest('.head'); const t = S.p.tracks.find(x => x.id === h?.dataset.id); if (!t) return;
  if (e.target.dataset.a === 'vol') { t.vol = +e.target.value; engine.sync(); if (S.tab === 'track' && S.sel.track === t.id) renderPanel(); }
});
$('heads').addEventListener('change', e => {
  const h = e.target.closest('.head'); const t = S.p.tracks.find(x => x.id === h?.dataset.id); if (!t) return;
  if (e.target.dataset.a === 'name') { t.name = e.target.value.trim() || t.name; commit(); }
  if (e.target.dataset.a === 'vol') commit();
});

// ---------- timeline ----------
const cv = $('cv'), rul = $('ruler'), hs = $('hscroll');
let dpr = 1;
function viewW() { return $('lane').clientWidth; }
function totalSec() { const p = S.p; return Math.max(songEnd(p) + 30, p.loop.end + 10, engine.position + 10, 120); }
function sizeCanvases() {
  if (!S.p) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = viewW(), h = S.p.tracks.length * ROW_H + 120;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.height = h + 'px';
  rul.width = Math.round(rul.clientWidth * dpr); rul.height = Math.round(30 * dpr);
  $('hspace').style.width = Math.max(w, totalSec() * S.pps) + 'px';
  hs.scrollLeft = S.left * S.pps;
  S.dirty = true;
}
const tx = s => (s - S.left) * S.pps;
function gridStep() { const beat = 60 / S.p.bpm, px = beat * S.pps; return px > 160 ? beat / 4 : px > 70 ? beat / 2 : px > 18 ? beat : beat * (S.p.beats || 4); }
const snapT = s => S.snap ? Math.round(s / gridStep()) * gridStep() : s;
function mix(hex, to, k) {
  const a = parseInt(hex.slice(1), 16), b = parseInt(to.slice(1), 16);
  const c = i => Math.round(((a >> i) & 255) * (1 - k) + ((b >> i) & 255) * k);
  return `rgb(${c(16)},${c(8)},${c(0)})`;
}
function draw() {
  if (!S.p || $('studio').hidden) return;
  drawRuler(); drawLanes();
}
function drawRuler() {
  const g = rul.getContext('2d'), w = rul.width / dpr, h = 30, p = S.p;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#1d1e24'; g.fillRect(0, 0, w, h);
  if (loopValid()) {
    const a = tx(p.loop.start), b = tx(p.loop.end);
    g.fillStyle = p.loop.on ? (p.punch ? '#ff474755' : '#6cc3ff55') : '#ffffff1a';
    g.fillRect(a, 0, b - a, 12);
  }
  const beat = 60 / p.bpm, bpb = p.beats || 4, bar = beat * bpb;
  const pxBar = bar * S.pps;
  let every = 1; while (pxBar * every < 44) every *= 2;
  const first = Math.max(0, Math.floor(S.left / bar));
  g.font = '11px system-ui'; g.textBaseline = 'top';
  for (let i = first; ; i++) {
    const x = tx(i * bar); if (x > w) break;
    if (i % every === 0) { g.fillStyle = '#a3a3ad'; g.fillText(String(i + 1), x + 3, 13); g.fillStyle = '#4a4b57'; g.fillRect(x, 12, 1, 18); }
    else { g.fillStyle = '#33343e'; g.fillRect(x, 22, 1, 8); }
  }
  const x = tx(engine.recording || engine.playing ? engine.position : engine.pos);
  g.fillStyle = engine.recording ? '#ff4747' : '#eeede8';
  g.beginPath(); g.moveTo(x - 6, 18); g.lineTo(x + 6, 18); g.lineTo(x, 30); g.fill();
}
function drawLanes() {
  const g = cv.getContext('2d'), w = cv.width / dpr, h = cv.height / dpr, p = S.p;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#121317'; g.fillRect(0, 0, w, h);
  p.tracks.forEach((t, i) => {
    if (t.id === S.sel.track) { g.fillStyle = '#1a1c24'; g.fillRect(0, i * ROW_H, w, ROW_H); }
    g.fillStyle = '#24252d'; g.fillRect(0, (i + 1) * ROW_H - 1, w, 1);
  });
  // grid
  const beat = 60 / p.bpm, bpb = p.beats || 4, pxBeat = beat * S.pps;
  const firstBeat = Math.max(0, Math.floor(S.left / beat));
  const rowsH = p.tracks.length * ROW_H;
  for (let b = firstBeat; ; b++) {
    const x = tx(b * beat); if (x > w) break;
    if (b % bpb === 0) { g.fillStyle = '#2a2c38'; g.fillRect(x, 0, 1, rowsH); }
    else if (pxBeat > 14) { g.fillStyle = '#1c1d25'; g.fillRect(x, 0, 1, rowsH); }
  }
  if (loopValid()) {
    const a = tx(p.loop.start), b = tx(p.loop.end);
    g.fillStyle = p.loop.on ? (p.punch ? '#ff474714' : '#6cc3ff12') : '#ffffff08';
    g.fillRect(a, 0, b - a, rowsH);
  }
  p.tracks.forEach((t, i) => { for (const c of t.clips) drawClip(g, t, c, i * ROW_H, w); });
  if (engine.recording) {
    const i = p.tracks.findIndex(t => t.id === p.armed);
    if (i >= 0) {
      const a = tx(Math.max(engine.recStartSong, 0)), b = tx(engine.position);
      if (b > a) { g.fillStyle = '#ff474755'; g.fillRect(a, i * ROW_H + 6, b - a, ROW_H - 12); g.fillStyle = '#ff4747'; g.fillRect(a, i * ROW_H + 6, b - a, 3); g.fillStyle = '#ffd0d0'; g.font = '600 12px system-ui'; g.fillText('Recording', a + 6, i * ROW_H + 24); }
    }
  }
  const x = tx(engine.recording || engine.playing ? engine.position : engine.pos);
  g.fillStyle = engine.recording ? '#ff4747' : '#eeede8'; g.fillRect(Math.round(x), 0, 1.5, rowsH);
}
function drawClip(g, t, c, y, w) {
  const x = tx(c.start), wpx = c.dur * S.pps;
  if (x > w || x + wpx < 0) return;
  const top = y + 6, hh = ROW_H - 12;
  const sel = c.id === S.sel.clip;
  g.fillStyle = c.muted ? '#24252c' : mix(t.color, '#15161a', 0.72);
  g.beginPath(); g.roundRect ? g.roundRect(x, top, wpx, hh, 6) : g.rect(x, top, wpx, hh); g.fill();
  g.fillStyle = c.muted ? '#3a3b44' : mix(t.color, '#15161a', 0.35);
  g.fillRect(x + 1, top + 1, Math.max(0, wpx - 2), 15);
  // waveform
  const peaks = engine.peaks.get(c.audioId), buf = engine.buffers.get(c.audioId);
  if (peaks && buf) {
    const sr = buf.sampleRate, gain = dbToGain(c.gain || 0), mid = top + 16 + (hh - 16) / 2, amp = (hh - 20) / 2;
    g.fillStyle = c.muted ? '#55565f' : t.color;
    const x0 = Math.max(0, Math.floor(x)), x1 = Math.min(w, Math.ceil(x + wpx));
    for (let px = x0; px < x1; px++) {
      const t0 = c.offset + (px - x) / S.pps, t1 = t0 + 1 / S.pps;
      let i0 = Math.floor(t0 * sr / 128), i1 = Math.max(i0 + 1, Math.ceil(t1 * sr / 128));
      i0 = Math.max(0, i0); i1 = Math.min(peaks.length, i1);
      let m = 0; for (let i = i0; i < i1; i++) if (peaks[i] > m) m = peaks[i];
      // fade shape
      const rel = (px - x) / S.pps;
      let f = 1;
      if (c.fadeIn > 0.01 && rel < c.fadeIn) f = rel / c.fadeIn;
      if (c.fadeOut > 0.01 && rel > c.dur - c.fadeOut) f = Math.min(f, (c.dur - rel) / c.fadeOut);
      const hgt = Math.min(1, m * gain) * amp * Math.max(0, f);
      if (hgt > 0.3) g.fillRect(px, mid - hgt, 1, hgt * 2);
    }
  }
  if (wpx > 30) {
    g.save(); g.beginPath(); g.rect(x, top, wpx, 16); g.clip();
    g.fillStyle = '#f4f3ee'; g.font = '600 11px system-ui'; g.textBaseline = 'top';
    g.fillText(c.name || 'Clip', Math.max(x, 0) + 6, top + 3);
    g.restore();
  }
  if (sel) { g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.beginPath(); g.roundRect ? g.roundRect(x + 1, top + 1, wpx - 2, hh - 2, 6) : g.rect(x + 1, top + 1, wpx - 2, hh - 2); g.stroke();
    g.fillStyle = '#ffffff'; g.fillRect(x + 2, top + hh / 2 - 10, 3, 20); g.fillRect(x + wpx - 5, top + hh / 2 - 10, 3, 20); }
}

let drag = null;
function local(e, el) { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function hitClip(t, x) {
  for (let i = t.clips.length - 1; i >= 0; i--) { const c = t.clips[i]; const a = tx(c.start), b = tx(c.start + c.dur); if (x >= a - 2 && x <= b + 2) return c; }
  return null;
}
cv.addEventListener('pointerdown', e => {
  if (!S.p) return;
  const { x, y } = local(e, cv);
  const row = Math.floor(y / ROW_H), t = S.p.tracks[row], sec = S.left + x / S.pps;
  cv.setPointerCapture(e.pointerId);
  const clip = t && !engine.recording ? hitClip(t, x) : null;
  if (clip) {
    const a = tx(clip.start), b = tx(clip.start + clip.dur), edge = Math.min(14, (b - a) / 4);
    const mode = x - a < edge ? 'trimL' : b - x < edge ? 'trimR' : 'move';
    drag = { mode, clip, x0: x, start: clip.start, offset: clip.offset, dur: clip.dur, moved: false };
    S.sel = { track: t.id, clip: clip.id };
  } else {
    drag = { mode: 'pan', x0: x, left0: S.left, moved: false, sec };
    if (t) S.sel = { track: t.id, clip: null };
  }
  renderHeads(); renderTabs(); renderPanel(); updateButtons(); S.dirty = true;
});
cv.addEventListener('pointermove', e => {
  if (!drag) { // cursor hint
    const { x, y } = local(e, cv); const t = S.p?.tracks[Math.floor(y / ROW_H)]; const c = t && hitClip(t, x);
    if (c) { const a = tx(c.start), b = tx(c.start + c.dur), edge = Math.min(14, (b - a) / 4); cv.style.cursor = (x - a < edge || b - x < edge) ? 'ew-resize' : 'grab'; } else cv.style.cursor = 'default';
    return;
  }
  const { x } = local(e, cv), dx = x - drag.x0;
  if (Math.abs(dx) > 4) drag.moved = true;
  if (!drag.moved) return;
  const ds = dx / S.pps, c = drag.clip;
  if (drag.mode === 'move') c.start = Math.max(0, snapT(drag.start + ds));
  else if (drag.mode === 'trimL') {
    let ns = snapT(drag.start + ds);
    ns = Math.max(drag.start - drag.offset, Math.min(drag.start + drag.dur - 0.05, ns, ));
    ns = Math.max(0, ns);
    c.offset = drag.offset + (ns - drag.start); c.dur = drag.dur - (ns - drag.start); c.start = ns;
  } else if (drag.mode === 'trimR') {
    const buf = engine.buffers.get(c.audioId), srcDur = buf ? buf.duration : drag.offset + drag.dur;
    let ne = snapT(drag.start + drag.dur + ds);
    ne = Math.min(drag.start + srcDur - drag.offset, Math.max(drag.start + 0.05, ne));
    c.dur = ne - drag.start;
  } else if (drag.mode === 'pan') {
    S.left = Math.max(0, drag.left0 - ds); hs.scrollLeft = S.left * S.pps;
  }
  if (drag.mode !== 'pan') { c.fadeIn = Math.min(c.fadeIn || 0, c.dur / 2); c.fadeOut = Math.min(c.fadeOut || 0, c.dur / 2); }
  S.dirty = true;
});
const endDrag = () => {
  if (!drag) return;
  if (drag.mode === 'pan' && !drag.moved) engine.seek(snapT(drag.sec) === snapT(drag.sec) ? drag.sec : drag.sec);
  else if (drag.mode !== 'pan' && drag.moved) { commit(); if (engine.playing) engine.seek(engine.position); renderPanel(); }
  drag = null; S.dirty = true;
};
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', () => { drag = null; });

let rdrag = null;
rul.addEventListener('pointerdown', e => {
  if (!S.p) return;
  const { x } = local(e, rul); rul.setPointerCapture(e.pointerId);
  rdrag = { x0: x, s0: S.left + x / S.pps, moved: false };
});
rul.addEventListener('pointermove', e => {
  if (!rdrag) return;
  const { x } = local(e, rul);
  if (Math.abs(x - rdrag.x0) > 5) rdrag.moved = true;
  if (!rdrag.moved) return;
  const s = S.left + x / S.pps, a = snapT(Math.min(rdrag.s0, s)), b = snapT(Math.max(rdrag.s0, s));
  S.p.loop.start = Math.max(0, a); S.p.loop.end = Math.max(a + 0.01, b); S.p.loop.on = true;
  updateButtons(); S.dirty = true;
});
rul.addEventListener('pointerup', () => {
  if (!rdrag) return;
  if (!rdrag.moved) engine.seek(rdrag.s0);
  else { if (!loopValid()) S.p.loop.on = false; commit(); updateButtons(); }
  rdrag = null; S.dirty = true;
});
hs.addEventListener('scroll', () => { S.left = hs.scrollLeft / S.pps; S.dirty = true; });
$('lane').addEventListener('wheel', e => {
  if (!S.p) return;
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); const { x } = local(e, cv); setZoom(S.pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15), x); }
  else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) { e.preventDefault(); hs.scrollLeft += (e.shiftKey ? e.deltaY : e.deltaX); }
}, { passive: false });
function setZoom(pps, anchorX = viewW() / 3) {
  const anchor = S.left + anchorX / S.pps;
  S.pps = Math.max(6, Math.min(600, pps));
  S.left = Math.max(0, anchor - anchorX / S.pps);
  sizeCanvases(); saveSettings();
}
$('zoomIn').onclick = () => setZoom(S.pps * 1.4);
$('zoomOut').onclick = () => setZoom(S.pps / 1.4);
$('snapBtn').onclick = () => { S.snap = !S.snap; updateButtons(); };
window.addEventListener('resize', () => { if (S.p) sizeCanvases(); });

// ---------- clip operations ----------
function splitAtPlayhead() {
  const t = curTrack(); if (!t || engine.recording) return;
  const pos = engine.playing ? engine.position : engine.pos;
  let c = curClip();
  if (!c || pos <= c.start || pos >= c.start + c.dur) c = [...t.clips].reverse().find(k => pos > k.start + 0.02 && pos < k.start + k.dur - 0.02);
  if (!c) { toast('Move the playhead over a clip on the selected track to split it.'); return; }
  const b = { ...c, id: uid(), name: c.name.replace(/ \(\d+\)$/, '') + ' (' + (t.clips.filter(k => k.audioId === c.audioId).length + 1) + ')', start: pos, offset: c.offset + (pos - c.start), dur: c.start + c.dur - pos, fadeIn: 0.005 };
  c.dur = pos - c.start; c.fadeOut = Math.min(c.fadeOut, 0.005) || 0.005;
  t.clips.splice(t.clips.indexOf(c) + 1, 0, b);
  S.sel.clip = b.id; commit(); renderPanel(); updateButtons(); S.dirty = true;
}
function deleteClip() {
  const t = curTrack(), c = curClip(); if (!c || engine.recording) return;
  t.clips.splice(t.clips.indexOf(c), 1); S.sel.clip = null;
  if (engine.playing) engine.seek(engine.position);
  commit(); renderPanel(); updateButtons(); S.dirty = true; $('emptyHint').hidden = S.p.tracks.some(x => x.clips.length);
}
function duplicateClip() {
  const t = curTrack(), c = curClip(); if (!c || engine.recording) return;
  const d = { ...c, id: uid(), start: c.start + c.dur };
  t.clips.push(d); S.sel.clip = d.id; commit(); renderPanel(); S.dirty = true;
}
$('splitBtn').onclick = splitAtPlayhead; $('delBtn').onclick = deleteClip; $('dupBtn').onclick = duplicateClip;

// ---------- tracks ----------
$('addVocal').onclick = () => {
  const p = S.p, n = p.tracks.filter(t => t.type === 'vocal').length + 1;
  const t = newTrack('vocal', 'Vocal ' + n, p.tracks.length);
  p.tracks.push(t); S.sel = { track: t.id, clip: null };
  if (!engine.recording) { p.armed = t.id; engine.setArmed(t.id); }
  engine.sync(); commit(); renderStudio();
};
$('importFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await importAudio(f); };
document.addEventListener('dragover', e => { if (S.p) e.preventDefault(); });
document.addEventListener('drop', e => { if (!S.p) return; e.preventDefault(); const f = e.dataTransfer.files[0]; if (f && /audio|\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(f.type + f.name)) importAudio(f); });
async function importAudio(file) {
  await engine.init();
  toast('Loading ' + file.name + '…', 8000);
  let buf;
  try { buf = await engine.ctx.decodeAudioData(await file.arrayBuffer()); }
  catch { toast("That file can't be opened here. Try an MP3 or WAV file."); return; }
  const p = S.p;
  const channels = []; for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) channels.push(buf.getChannelData(c).slice());
  const audioId = uid();
  try { await store.putAudio({ id: audioId, projectId: p.id, sr: buf.sampleRate, channels }); }
  catch (e) { toast('Not enough space on this device to save that file.'); return; }
  engine.addBuffer(audioId, buf);
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 30) || 'Beat';
  const t = newTrack('beat', name, p.tracks.length);
  t.clips.push({ id: uid(), audioId, name, start: 0, offset: 0, dur: buf.duration, gain: 0, fadeIn: 0, fadeOut: 0, muted: false });
  p.tracks.unshift(t); S.sel = { track: t.id, clip: null };
  engine.sync(); commit(); renderStudio();
  toast('Beat added. Set the BPM to match it so the click and grid line up.', 4000);
}

// ---------- transport & recording ----------
async function togglePlay() {
  await engine.init();
  if (engine.recording) return finishRecording();
  if (engine.playing) engine.stop(); else engine.play();
  updateButtons();
}
function armedTrack() { return S.p.tracks.find(t => t.id === S.p.armed && t.type === 'vocal') || null; }
async function startRecording() {
  const p = S.p;
  await engine.init();
  let t = armedTrack();
  if (!t) {
    t = curTrack()?.type === 'vocal' ? curTrack() : p.tracks.find(x => x.type === 'vocal');
    if (!t) { t = newTrack('vocal', 'Vocal 1', p.tracks.length); p.tracks.push(t); engine.sync(); }
    p.armed = t.id; renderHeads();
  }
  engine.setArmed(t.id);
  try { await engine.ensureMic(); }
  catch (e) { micHelp(e); return; }
  if (!S.askedPersist) { S.askedPersist = true; store.askPersist(); }
  let from = engine.playing ? engine.position : engine.pos;
  if (p.punch && loopValid()) from = Math.max(0, p.loop.start - (p.countIn ? 0 : (60 / p.bpm) * (p.beats || 4)));
  if (engine.playing) engine.stop();
  await engine.record({ countInBars: +p.countIn || 0, from });
  S.recTrack = t.id;
  updateButtons(); S.dirty = true;
}
async function finishRecording() {
  if (!engine.recording) return;
  const p = S.p;
  const r = await engine.stopRecording();
  updateButtons(); S.dirty = true;
  if (!r || r.empty) { toast('Nothing was recorded.'); return; }
  const t = p.tracks.find(x => x.id === S.recTrack) || armedTrack();
  if (!t) return;
  let start = r.startSong, offset = 0, dur = r.data.length / r.sr;
  if (p.punch && loopValid()) {
    const a = Math.max(start, p.loop.start), b = Math.min(start + dur, p.loop.end);
    if (b - a < 0.05) { toast('Nothing landed inside the punch range.'); return; }
    offset = a - start; start = a; dur = b - a;
  }
  let peak = 0; for (let i = 0; i < r.data.length; i++) { const v = Math.abs(r.data[i]); if (v > peak) peak = v; }
  const audioId = uid();
  try { await store.putAudio({ id: audioId, projectId: p.id, sr: r.sr, channels: [r.data] }); }
  catch (e) { toast('Not enough space on this device to save the take.'); return; }
  const buf = new AudioBuffer({ numberOfChannels: 1, length: r.data.length, sampleRate: r.sr });
  buf.copyToChannel(r.data, 0); engine.addBuffer(audioId, buf);
  p.takeCount = (p.takeCount || 0) + 1;
  const clip = { id: uid(), audioId, name: 'Take ' + p.takeCount, start, offset, dur, gain: 0, fadeIn: 0.005, fadeOut: 0.01, muted: false };
  t.clips.push(clip);
  S.sel = { track: t.id, clip: clip.id };
  commit(); renderHeads(); renderTabs(); renderPanel(); updateButtons();
  $('emptyHint').hidden = true;
  if (peak > 0.985) toast('Part of that take was too loud and clipped. Turn the mic level down in Setup, or step back a little.', 5000);
  else if (peak < 0.05) toast('That take is very quiet. Check the mic or turn the mic level up in Setup.', 5000);
  else toast(clip.name + ' saved.');
}
function micHelp(e) {
  const insecure = !window.isSecureContext || !navigator.mediaDevices;
  const msg = insecure ? 'This page needs to be opened from its https:// link for the microphone to work.'
    : (e && e.name === 'NotFoundError') ? 'No microphone was found. Plug one in or check your device settings, then try again.'
    : 'Vocal Booth needs your microphone to record. Allow the microphone for this site (on iPhone: tap "aA" in Safari\'s address bar, then Website Settings, then Microphone; on Windows: click the lock icon next to the address), then try again.';
  modal(`<h3>Microphone</h3><p>${esc(msg)}</p><div class="acts"><button class="primary" data-v>OK</button></div>`, (b, close) => b.querySelector('[data-v]').onclick = () => close());
}
$('playBtn').onclick = togglePlay;
$('recBtn').onclick = async () => { if (engine.recording) await finishRecording(); else await startRecording(); };
$('toStart').onclick = () => { if (!engine.recording) { engine.seek(0); S.left = 0; hs.scrollLeft = 0; S.dirty = true; } };
engine.onState = () => updateButtons();
engine.onTick = () => {
  const p = S.p; if (!p) return;
  if (engine.recording && p.punch && loopValid() && engine.position > p.loop.end + 0.3) finishRecording();
};
engine.onInputLevel = pk => { S.inPeak = Math.max(pk, S.inPeak * 0.85); if (pk > 0.98) S.clipHold = 90; };
engine.onPitch = (id, d) => { S.pitch = d; S.pitchT = performance.now(); };

// header controls
$('songName').onchange = e => { S.p.name = e.target.value.trim() || S.p.name; commit(); };
$('bpm').onchange = e => { const v = Math.round(Math.max(40, Math.min(240, +e.target.value || S.p.bpm))); S.p.bpm = v; e.target.value = v; engine.sync(); commit(); S.dirty = true; };
let taps = [];
$('tapBtn').onclick = () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now); if (taps.length > 6) taps.shift();
  if (taps.length >= 3) {
    const iv = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    const v = Math.round(60000 / iv); if (v >= 40 && v <= 240) { S.p.bpm = v; $('bpm').value = v; engine.sync(); commit(); S.dirty = true; }
  }
};
$('keySel').innerHTML = KEYS.map((k, i) => `<option value="${i}">${k}</option>`).join('');
$('scaleSel').innerHTML = Object.entries(SCALE_NAMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
$('keySel').onchange = e => { S.p.key = +e.target.value; engine.sync(); commit(); if (S.tab === 'tune') renderPanel(); };
$('scaleSel').onchange = e => { S.p.scale = e.target.value; engine.sync(); commit(); if (S.tab === 'tune') renderPanel(); };
$('metBtn').onclick = () => { S.p.metronome = !S.p.metronome; commit(); updateButtons(); };
$('countSel').onchange = e => { S.p.countIn = +e.target.value; commit(); };
function ensureLoopRange() {
  const p = S.p;
  if (loopValid()) return;
  const bar = (60 / p.bpm) * (p.beats || 4), pos = engine.pos;
  p.loop.start = Math.floor(pos / bar) * bar; p.loop.end = p.loop.start + 4 * bar;
}
$('loopBtn').onclick = () => { const p = S.p; if (!p.loop.on) ensureLoopRange(); p.loop.on = !p.loop.on; commit(); updateButtons(); S.dirty = true; if (engine.playing && !engine.recording) engine.seek(engine.position); };
$('punchBtn').onclick = () => {
  const p = S.p; p.punch = !p.punch;
  if (p.punch) { ensureLoopRange(); toast('Punch is on: recording keeps only the marked range on the ruler. Drag on the ruler to change it.', 4500); }
  commit(); updateButtons(); S.dirty = true;
};
$('monBtn').onclick = async () => {
  const p = S.p;
  if (!p.monitor) {
    try { await engine.ensureMic(); } catch (e) { micHelp(e); return; }
    let t = armedTrack();
    if (!t) { t = curTrack()?.type === 'vocal' ? curTrack() : p.tracks.find(x => x.type === 'vocal'); if (t) { p.armed = t.id; engine.setArmed(t.id); renderHeads(); } }
    toast('Use headphones, or the speakers will feed back into the mic.', 4000);
  }
  p.monitor = !p.monitor; engine.setMonitor(p.monitor); commit(); updateButtons();
};
$('undoBtn').onclick = undo; $('redoBtn').onclick = redo;
$('backBtn').onclick = showLibrary;
$('exportBtn').onclick = openExport;

document.addEventListener('keydown', e => {
  if (!S.p || $('studio').hidden || !$('modal').hidden) return;
  const tag = e.target.tagName;
  if ((tag === 'INPUT' && !/range|checkbox/.test(e.target.type)) || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'r' && !mod) { e.preventDefault(); $('recBtn').click(); }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && curClip()) { e.preventDefault(); deleteClip(); }
  else if (e.key === 's' && !mod) splitAtPlayhead();
  else if (e.key === 'l' && !mod) $('loopBtn').click();
  else if (e.key === 'Home') $('toStart').click();
  else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateClip(); }
  else if (e.key === '=' || e.key === '+') setZoom(S.pps * 1.4);
  else if (e.key === '-') setZoom(S.pps / 1.4);
});

// ---------- inspector ----------
const TABS = [
  ['track', 'Track'], ['tune', 'Autotune'], ['eq', 'EQ'], ['dyn', 'Compressor'], ['clean', 'Clean up'], ['clip', 'Clip'], ['mix', 'Reverb & mix'], ['setup', 'Setup'],
];
function tabsFor(t) { return TABS.filter(([k]) => !(t && t.type === 'beat' && (k === 'tune' || k === 'clean')) && !(!t && ['track', 'tune', 'eq', 'dyn', 'clean', 'clip'].includes(k))); }
function renderTabs() {
  const t = curTrack(), list = tabsFor(t);
  if (!list.some(([k]) => k === S.tab)) S.tab = list[0][0];
  $('tabs').innerHTML = list.map(([k, n]) => `<button role="tab" data-tab="${k}" aria-selected="${S.panelOpen && k === S.tab}">${n}</button>`).join('') +
    `<button class="collapse" data-tab="_toggle" title="Show or hide this panel">${S.panelOpen ? 'Hide' : 'Show'}</button>`;
}
$('tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  if (b.dataset.tab === '_toggle') S.panelOpen = !S.panelOpen;
  else { S.tab = b.dataset.tab; S.panelOpen = true; }
  renderTabs(); renderPanel(); setTimeout(sizeCanvases, 0);
});

let binds = [];
function rng(label, obj, key, o) {
  const id = 'b' + binds.length; binds.push({ id, obj, key, o, kind: 'range' });
  const v = obj[key];
  const pos = o.log ? Math.round(1000 * Math.log(v / o.min) / Math.log(o.max / o.min)) : v;
  return `<div class="ctl"><div class="lab"><span>${label}</span><b id="${id}v">${o.fmt ? o.fmt(v) : v}</b></div><input type="range" id="${id}" aria-label="${esc(label)}" min="${o.log ? 0 : o.min}" max="${o.log ? 1000 : o.max}" step="${o.log ? 1 : (o.step ?? 1)}" value="${pos}"></div>`;
}
function swc(label, obj, key, after) {
  const id = 'b' + binds.length; binds.push({ id, obj, key, o: { after }, kind: 'check' });
  return `<label class="switch"><input type="checkbox" id="${id}" ${obj[key] ? 'checked' : ''}>${label}</label>`;
}
function sel(label, obj, key, opts, after) {
  const id = 'b' + binds.length; binds.push({ id, obj, key, o: { after }, kind: 'select' });
  return `<label class="ctl"><span class="lab"><span>${label}</span></span><select id="${id}">${Object.entries(opts).map(([v, n]) => `<option value="${esc(v)}" ${String(obj[key]) === v ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
}
function bindAll(root) {
  for (const b of binds) {
    const el = root.querySelector('#' + b.id); if (!el) continue;
    if (b.kind === 'range') {
      el.oninput = () => {
        let v = +el.value;
        if (b.o.log) { v = b.o.min * Math.pow(b.o.max / b.o.min, v / 1000); v = v > 1000 ? Math.round(v / 10) * 10 : Math.round(v); }
        b.obj[b.key] = v;
        root.querySelector('#' + b.id + 'v').textContent = b.o.fmt ? b.o.fmt(v) : v;
        b.o.after?.(v); engine.sync(); S.dirty = true;
      };
      el.onchange = () => commit();
    } else if (b.kind === 'check') {
      el.onchange = () => { b.obj[b.key] = el.checked; b.o.after?.(el.checked); engine.sync(); commit(); renderHeads(); };
    } else {
      el.onchange = () => { const v = el.value; b.obj[b.key] = /^-?\d+(\.\d+)?$/.test(v) && typeof b.obj[b.key] === 'number' ? +v : v; b.o.after?.(v); engine.sync(); commit(); };
    }
  }
  binds = [];
}
function renderPanel() {
  const panel = $('panel');
  panel.classList.toggle('closed', !S.panelOpen);
  if (!S.p || !S.panelOpen) return;
  const t = curTrack(), p = S.p;
  binds = [];
  let h = '';
  const no = '<p class="help">Select a track first.</p>';
  switch (S.tab) {
    case 'track': h = t ? panelTrack(t) : no; break;
    case 'tune': h = t ? panelTune(t) : no; break;
    case 'eq': h = t ? panelEq(t) : no; break;
    case 'dyn': h = t ? panelDyn(t) : no; break;
    case 'clean': h = t ? panelClean(t) : no; break;
    case 'clip': h = panelClip(); break;
    case 'mix': h = panelMix(p); break;
    case 'setup': h = panelSetup(); break;
  }
  panel.innerHTML = h;
  bindAll(panel);
  afterPanel(panel);
}
function panelTrack(t) {
  const isV = t.type === 'vocal';
  return `<div class="sect"><h4>${esc(t.name)}</h4><span class="help" style="margin:0">${isV ? 'Vocal track' : 'Beat track'}</span></div>
  ${isV ? `<div class="sect"><span class="help" style="margin:0">Vocal sound:</span><div class="presets">${Object.entries(PRESETS).map(([k, v]) => `<button class="chip" data-preset="${k}">${esc(v.name)}</button>`).join('')}</div></div>` : ''}
  <div class="grid">
    ${rng('Volume', t, 'vol', { min: -60, max: 6, step: 0.5, fmt: fmtDb, after: () => renderHeadsVol() })}
    ${rng('Pan', t, 'pan', { min: -1, max: 1, step: 0.05, fmt: fmtPan })}
    ${rng('Reverb amount', t.sends, 'reverb', { min: 0, max: 1, step: 0.01, fmt: fmtPct })}
    ${rng('Echo (delay) amount', t.sends, 'delay', { min: 0, max: 1, step: 0.01, fmt: fmtPct })}
  </div>
  <div class="sect" style="margin-top:12px">
    <div class="presets">${COLORS.map(c => `<button class="chip" data-color="${c}" aria-label="Color" style="background:${c};width:28px;min-height:28px;padding:0;border-color:${c === t.color ? '#fff' : 'transparent'}"></button>`).join('')}</div>
    <button class="chip" data-act="up">Move up</button><button class="chip" data-act="down">Move down</button>
    <button class="chip danger" data-act="deltrack">Delete track</button>
  </div>`;
}
function renderHeadsVol() { const t = curTrack(); const el = document.querySelector(`.head[data-id="${t.id}"] [data-a=vol]`); if (el) el.value = t.vol; }
function panelTune(t) {
  const f = t.fx.tune, p = S.p;
  return `<div class="sect"><h4>Autotune</h4>${swc('On', f, 'on')}
    <div class="presets"><button class="chip" data-tune="robot">Hard (robot)</button><button class="chip" data-tune="smooth">Smooth</button><button class="chip" data-tune="subtle">Subtle</button></div></div>
  <p class="help">Pulls your voice to the nearest note in the song's key. Set the key and scale of your beat. Turn on Hear me (with headphones) to hear it while you sing. Recordings stay clean, so you can change this any time.</p>
  <div class="grid">
    ${sel('Key', p, 'key', Object.fromEntries(KEYS.map((k, i) => [String(i), k])), () => { $('keySel').value = p.key; })}
    ${sel('Scale', p, 'scale', SCALE_NAMES, () => { $('scaleSel').value = p.scale; })}
    ${rng('Speed', f, 'speed', { min: 0, max: 200, step: 1, fmt: v => v < 1 ? 'Instant (robot)' : v + ' ms' + (v > 80 ? ' (natural)' : '') })}
    ${rng('Amount', f, 'amount', { min: 0, max: 100, step: 1, fmt: v => v + '%' })}
    ${rng('Transpose (for harmonies)', f, 'transpose', { min: -12, max: 12, step: 1, fmt: v => v === 0 ? 'None' : (v > 0 ? '+' : '') + v + ' semitones' })}
    <div class="tuner" id="tuner"><div class="note" id="tnNote">–</div><div class="scale"><i id="tnNeedle"></i></div><small id="tnInfo">Sing with Hear me or Record on</small></div>
  </div>`;
}
function panelEq(t) {
  const e = t.fx.eq;
  return `<div class="sect"><h4>EQ</h4>${swc('On', e, 'on')}</div>
  <canvas id="eqCanvas"></canvas>
  <div class="grid">
    ${rng('Low cut (removes rumble)', e, 'hpf', { min: 20, max: 600, log: true, fmt: fmtHz })}
    ${rng('Low: frequency', e.low, 'f', { min: 50, max: 600, log: true, fmt: fmtHz })}
    ${rng('Low: boost / cut', e.low, 'g', { min: -15, max: 15, step: 0.5, fmt: fmtDb })}
    ${rng('Mid: frequency', e.mid, 'f', { min: 150, max: 4000, log: true, fmt: fmtHz })}
    ${rng('Mid: boost / cut', e.mid, 'g', { min: -15, max: 15, step: 0.5, fmt: fmtDb })}
    ${rng('Mid: width', e.mid, 'q', { min: 0.3, max: 6, step: 0.1, fmt: v => 'Q ' + (+v).toFixed(1) })}
    ${rng('Presence: frequency', e.pres, 'f', { min: 1500, max: 9000, log: true, fmt: fmtHz })}
    ${rng('Presence: boost / cut', e.pres, 'g', { min: -15, max: 15, step: 0.5, fmt: fmtDb })}
    ${rng('Air: frequency', e.high, 'f', { min: 4000, max: 16000, log: true, fmt: fmtHz })}
    ${rng('Air: boost / cut', e.high, 'g', { min: -15, max: 15, step: 0.5, fmt: fmtDb })}
  </div>`;
}
function panelDyn(t) {
  const k = t.fx.comp;
  return `<div class="sect"><h4>Compressor</h4>${swc('On', k, 'on')}<span class="help" style="margin:0">Evens out loud and quiet words. Turning down now: <b id="grVal">0.0 dB</b></span></div>
  <div class="grid">
    ${rng('Threshold', k, 'thr', { min: -60, max: 0, step: 0.5, fmt: fmtDb })}
    ${rng('Ratio', k, 'ratio', { min: 1, max: 20, step: 0.1, fmt: v => (+v).toFixed(1) + ' : 1' })}
    ${rng('Attack', k, 'atk', { min: 0.5, max: 100, step: 0.5, fmt: v => (+v).toFixed(1) + ' ms' })}
    ${rng('Release', k, 'rel', { min: 20, max: 1000, step: 5, fmt: fmtMs })}
    ${rng('Make-up gain', k, 'makeup', { min: 0, max: 18, step: 0.5, fmt: fmtDb })}
  </div>`;
}
function panelClean(t) {
  const g = t.fx.gate, d = t.fx.deess;
  return `<div class="sect"><h4>Noise gate</h4>${swc('On', g, 'on')}</div>
  <p class="help">Turns the track down between your words, so room noise and hiss go away.</p>
  <div class="grid">
    ${rng('Threshold', g, 'thr', { min: -80, max: -20, step: 1, fmt: fmtDb })}
    ${rng('How much to turn down', g, 'range', { min: 6, max: 60, step: 1, fmt: v => v + ' dB' })}
  </div>
  <div class="sect" style="margin-top:14px"><h4>De-esser</h4>${swc('On', d, 'on')}</div>
  <p class="help">Softens harsh "s" and "t" sounds.</p>
  <div class="grid">
    ${rng('Threshold', d, 'thr', { min: -50, max: -6, step: 1, fmt: fmtDb })}
    ${rng('Frequency', d, 'freq', { min: 3000, max: 10000, log: true, fmt: fmtHz })}
  </div>`;
}
function panelClip() {
  const t = curTrack(), c = curClip();
  if (!c) return '<p class="help">Tap a clip on the timeline to edit it. Drag a clip to move it, or drag its edges to trim.</p>';
  const takes = t.clips.filter(k => k.start < c.start + c.dur && k.start + k.dur > c.start);
  return `<div class="sect"><h4>${esc(c.name)}</h4>
    <button class="chip" data-act="rename">Rename</button><button class="chip" data-act="norm">Normalize</button><button class="chip" data-act="split">Split at playhead</button>
    <button class="chip" data-act="dup">Duplicate</button><button class="chip" data-act="mutec">${c.muted ? 'Unmute clip' : 'Mute clip'}</button><button class="chip danger" data-act="delc">Delete</button></div>
  <div class="grid">
    ${rng('Clip volume', c, 'gain', { min: -24, max: 18, step: 0.5, fmt: fmtDb })}
    ${rng('Fade in', c, 'fadeIn', { min: 0, max: Math.max(0.01, Math.min(4, c.dur / 2)), step: 0.005, fmt: v => (+v).toFixed(2) + ' s' })}
    ${rng('Fade out', c, 'fadeOut', { min: 0, max: Math.max(0.01, Math.min(4, c.dur / 2)), step: 0.005, fmt: v => (+v).toFixed(2) + ' s' })}
  </div>
  ${takes.length > 1 ? `<div class="sect" style="margin-top:14px"><h4>Takes here</h4><span class="help" style="margin:0">The take at the top of the list is the one you hear.</span></div>
  <div class="takes">${[...takes].reverse().map((k, i) => `<div class="take ${i === 0 ? 'top' : ''}"><span>${esc(k.name)} · ${fmtTime(k.dur)}</span>${i === 0 ? '<b>Playing</b>' : `<button data-take="${k.id}">Use this take</button>`}<button data-sel="${k.id}">Select</button></div>`).join('')}</div>` : ''}`;
}
function panelMix(p) {
  const m = p.master;
  return `<div class="sect"><h4>Master</h4>${swc('Limiter (stops clipping)', m, 'limiter')}<span class="help" style="margin:0">Level: <b id="mLevel">−∞</b></span></div>
  <div class="grid">${rng('Master volume', m, 'vol', { min: -24, max: 6, step: 0.5, fmt: fmtDb })}</div>
  <div class="sect" style="margin-top:14px"><h4>Reverb</h4><span class="help" style="margin:0">Each track's amount is on its Track tab.</span></div>
  <div class="grid">
    ${sel('Room', m.reverb, 'type', REVERB_TYPES)}
    ${rng('Length', m.reverb, 'decay', { min: 0.3, max: 6, step: 0.1, fmt: v => (+v).toFixed(1) + ' s' })}
    ${rng('Pre-delay', m.reverb, 'pre', { min: 0, max: 120, step: 1, fmt: fmtMs })}
    ${rng('Reverb level', m.reverb, 'level', { min: 0, max: 1.5, step: 0.01, fmt: fmtPct })}
  </div>
  <div class="sect" style="margin-top:14px"><h4>Echo (delay)</h4><span class="help" style="margin:0">Timed to the BPM.</span></div>
  <div class="grid">
    ${sel('Timing', m.delay, 'div', { '1/4': 'Quarter note', '1/8': 'Eighth note', '1/8d': 'Dotted eighth', '1/16': 'Sixteenth', '1/2': 'Half note' })}
    ${rng('Repeats', m.delay, 'feedback', { min: 0, max: 0.85, step: 0.01, fmt: fmtPct })}
    ${rng('Echo level', m.delay, 'level', { min: 0, max: 1.5, step: 0.01, fmt: fmtPct })}
  </div>`;
}
function panelSetup() {
  const st = engine.settings;
  const auto = engine.ctx ? Math.round(((engine.ctx.baseLatency || 0) + (engine.ctx.outputLatency || 0) + (engine.mic ? engine.mic.inLatency : 0.01)) * 1000) : 0;
  return `<div class="sect"><h4>Microphone</h4></div>
  <div class="grid">
    <label class="ctl"><span class="lab"><span>Input</span></span><select id="devSel"><option value="">Default microphone</option></select></label>
    ${rng('Mic level', st, 'inputGain', { min: -12, max: 24, step: 0.5, fmt: fmtDb, after: v => { engine.setInputGain(v); saveSettings(); } })}
    ${rng('Click volume', st, 'metVol', { min: 0, max: 1, step: 0.05, fmt: fmtPct, after: v => { if (engine.metGain) engine.metGain.gain.value = v; saveSettings(); } })}
  </div>
  <p class="help">Recordings are made at full quality with your browser's echo cancelling, noise reduction and auto volume turned off. Aim for the mic meter to peak in the yellow, not the red.</p>
  <div class="sect" style="margin-top:10px"><h4>Timing (latency)</h4></div>
  <p class="help">Your device adds a small delay between hearing the beat and recording your voice. Vocal Booth moves each take back by this amount so it lands on the beat. Measured: <b>${st.measuredMs > 0 ? st.measuredMs + ' ms' : 'not yet'}</b>. Estimated by the browser: ${auto} ms.</p>
  <div class="grid">
    ${rng('Fine adjust', st, 'latencyMs', { min: -150, max: 150, step: 1, fmt: v => (v > 0 ? '+' : '') + v + ' ms', after: () => saveSettings() })}
    <div class="ctl"><button id="measureBtn">Measure the delay</button><span class="help">Unplug headphones, turn the volume up, and keep the room quiet. It plays six clicks.</span></div>
    ${st.measuredMs > 0 ? '<div class="ctl"><button id="clearMeasure">Use the browser estimate instead</button></div>' : ''}
  </div>
  <div class="sect" style="margin-top:10px"><h4>Privacy</h4></div>
  <p class="help">Everything you record stays in this browser on this device. Nothing is uploaded, there is no account, and the app sends no data about you anywhere. Exports and backups are saved straight to your device.</p>
  <p class="help">Keys: Space play/stop · R record · S split · Delete remove clip · Ctrl+Z undo · Ctrl+D duplicate · L loop · Ctrl+scroll zoom.</p>`;
}
async function afterPanel(panel) {
  panel.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
    const t = curTrack(), pr = PRESETS[b.dataset.preset];
    t.fx = mergeFx(t.fx, structuredClone(pr.fx)); Object.assign(t.sends, pr.sends);
    engine.sync(); commit(); renderHeads(); renderPanel(); toast(pr.name + ' sound applied.');
  });
  panel.querySelectorAll('[data-tune]').forEach(b => b.onclick = () => {
    const f = curTrack().fx.tune, k = b.dataset.tune;
    Object.assign(f, { on: true, ...(k === 'robot' ? { speed: 0, amount: 100 } : k === 'smooth' ? { speed: 35, amount: 100 } : { speed: 90, amount: 60 }) });
    engine.sync(); commit(); renderHeads(); renderPanel();
  });
  panel.querySelectorAll('[data-color]').forEach(b => b.onclick = () => { curTrack().color = b.dataset.color; commit(); renderHeads(); renderPanel(); S.dirty = true; });
  panel.querySelectorAll('[data-act]').forEach(b => b.onclick = async () => {
    const a = b.dataset.act, t = curTrack(), p = S.p;
    if (a === 'up' || a === 'down') { const i = p.tracks.indexOf(t), j = a === 'up' ? i - 1 : i + 1; if (j < 0 || j >= p.tracks.length) return; p.tracks.splice(i, 1); p.tracks.splice(j, 0, t); commit(); renderHeads(); S.dirty = true; }
    if (a === 'deltrack') {
      if (engine.recording) return;
      if (t.clips.length && !await confirmBox('Delete this track?', `"${t.name}" and its clips will be removed. You can undo this.`, 'Delete', true)) return;
      engine.stop(); p.tracks.splice(p.tracks.indexOf(t), 1); if (p.armed === t.id) p.armed = null;
      S.sel = { track: p.tracks[0]?.id || null, clip: null }; engine.sync(); commit(); renderStudio();
    }
    if (a === 'rename') { const c = curClip(); const n = await promptBox('Rename clip', c.name); if (n) { c.name = n; commit(); renderPanel(); S.dirty = true; } }
    if (a === 'norm') {
      const c = curClip(), buf = engine.buffers.get(c.audioId); if (!buf) return;
      const sr = buf.sampleRate, a0 = Math.floor(c.offset * sr), a1 = Math.min(buf.length, Math.ceil((c.offset + c.dur) * sr));
      let pk = 0; for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = a0; i < a1; i++) { const v = Math.abs(d[i]); if (v > pk) pk = v; } }
      if (pk > 0) { c.gain = Math.round((-1 - 20 * Math.log10(pk)) * 2) / 2; commit(); renderPanel(); S.dirty = true; toast('Clip volume set to ' + fmtDb(c.gain) + '.'); }
    }
    if (a === 'split') splitAtPlayhead();
    if (a === 'dup') duplicateClip();
    if (a === 'delc') deleteClip();
    if (a === 'mutec') { const c = curClip(); c.muted = !c.muted; commit(); renderPanel(); S.dirty = true; if (engine.playing) engine.seek(engine.position); }
  });
  panel.querySelectorAll('[data-take]').forEach(b => b.onclick = () => {
    const t = curTrack(), c = t.clips.find(k => k.id === b.dataset.take); if (!c) return;
    t.clips.splice(t.clips.indexOf(c), 1); t.clips.push(c); c.muted = false; S.sel.clip = c.id;
    commit(); renderPanel(); S.dirty = true; if (engine.playing) engine.seek(engine.position);
  });
  panel.querySelectorAll('[data-sel]').forEach(b => b.onclick = () => { S.sel.clip = b.dataset.sel; renderPanel(); S.dirty = true; });
  if ($('eqCanvas')) { drawEq(); panel.querySelectorAll('input').forEach(i => i.addEventListener('input', () => setTimeout(drawEq, 80))); }
  const dev = $('devSel');
  if (dev) {
    try {
      const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
      dev.innerHTML = '<option value="">Default microphone</option>' + list.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || 'Microphone ' + (i + 1))}</option>`).join('');
      dev.value = engine.settings.deviceId || '';
      if (!list.some(d => d.label)) dev.insertAdjacentHTML('beforeend', '<option disabled>Press Record or Hear me once to see mic names</option>');
    } catch {}
    dev.onchange = async () => { engine.settings.deviceId = dev.value; saveSettings(); if (engine.mic) { try { await engine.ensureMic(); toast('Microphone changed.'); } catch (e) { micHelp(e); } } };
  }
  $('measureBtn')?.addEventListener('click', async e => {
    const btn = e.target;
    if (engine.recording) await finishRecording();
    btn.disabled = true; btn.textContent = 'Listening…';
    try {
      engine.stop();
      const r = await engine.measureLatency();
      if (r.ok) { engine.settings.measuredMs = r.ms; engine.settings.latencyMs = 0; saveSettings(); toast('Measured ' + r.ms + ' ms. Takes will line up with the beat.'); }
      else if (r.reason === 'noisy') toast('There was too much sound while measuring. Make sure nothing else is playing and the room is quiet, then try again.', 5000);
      else toast(r.reason === 'quiet' ? "The mic didn't hear the clicks. Turn the volume up and unplug headphones, then try again." : 'The result was unclear. Try again in a quieter room.', 5000);
    } catch (err) { micHelp(err); }
    renderPanel();
  });
  $('clearMeasure')?.addEventListener('click', () => { engine.settings.measuredMs = 0; saveSettings(); renderPanel(); });
}
function drawEq() {
  const c = $('eqCanvas'), t = curTrack(); if (!c || !t) return;
  const s = engine.strips.get(t.id);
  const w = c.clientWidth, h = c.clientHeight; c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#0c0c0f'; g.fillRect(0, 0, w, h);
  const fmin = 20, fmax = 20000, n = Math.max(64, Math.floor(w));
  const freqs = new Float32Array(n); for (let i = 0; i < n; i++) freqs[i] = fmin * Math.pow(fmax / fmin, i / (n - 1));
  g.strokeStyle = '#26272f'; g.lineWidth = 1; g.font = '10px system-ui'; g.fillStyle = '#6e6f7a';
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = w * Math.log(f / fmin) / Math.log(fmax / fmin); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : f, x + 2, h - 4); }
  const yOf = db => h / 2 - db / 18 * (h / 2 - 8);
  g.beginPath(); g.moveTo(0, yOf(0)); g.lineTo(w, yOf(0)); g.stroke();
  if (!s) return;
  const tot = new Float32Array(n).fill(0), mag = new Float32Array(n), ph = new Float32Array(n);
  for (const f of [s.hpf, s.low, s.mid, s.pres, s.high]) { f.getFrequencyResponse(freqs, mag, ph); for (let i = 0; i < n; i++) tot[i] += 20 * Math.log10(Math.max(1e-6, mag[i])); }
  g.strokeStyle = t.fx.eq.on ? t.color : '#55565f'; g.lineWidth = 2; g.beginPath();
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * w, y = Math.max(2, Math.min(h - 2, yOf(tot[i]))); i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
}

// ---------- export ----------
async function openExport() {
  const p = S.p;
  if (engine.recording) await finishRecording();
  engine.stop();
  if (!songEnd(p)) { toast('Record or import something first.'); return; }
  const canLoop = loopValid();
  await modal(`<h3>Export your song</h3>
    <p>The file is made on this device and saved to it. Nothing is uploaded.</p>
    <label class="opt">Format<select id="exFmt"><option value="wav24">WAV, 24-bit (best quality)</option><option value="wav16">WAV, 16-bit (CD quality)</option><option value="mp3-320">MP3, 320 kbps (small file)</option><option value="mp3-192">MP3, 192 kbps (smaller)</option></select></label>
    <label class="opt">What to export<select id="exWhat"><option value="mix">The full mix</option><option value="stems">Each track as its own file (stems)</option></select></label>
    <label class="opt">Part<select id="exRange"><option value="all">Whole song</option>${canLoop ? '<option value="loop">Only the marked range</option>' : ''}</select></label>
    <label class="switch"><input type="checkbox" id="exNorm" checked>Make it as loud as possible without clipping</label>
    <div class="progress" id="exProg" hidden><i></i></div>
    <div class="files" id="exFiles"></div>
    <div class="acts"><button data-v="close">Close</button><button class="primary" id="exGo">Export</button></div>`,
  (b, close) => {
    b.querySelector('[data-v=close]').onclick = () => close();
    b.querySelector('#exGo').onclick = async () => {
      const go = b.querySelector('#exGo'); go.disabled = true;
      const fmt = b.querySelector('#exFmt').value, what = b.querySelector('#exWhat').value, range = b.querySelector('#exRange').value, norm = b.querySelector('#exNorm').checked;
      const from = range === 'loop' ? p.loop.start : 0, to = range === 'loop' ? p.loop.end : songEnd(p);
      const jobs = what === 'stems' ? p.tracks.filter(t => t.clips.length).map(t => ({ name: t.name, trackId: t.id })) : [{ name: null, trackId: null }];
      const prog = b.querySelector('#exProg'), bar = prog.querySelector('i'), files = b.querySelector('#exFiles');
      prog.hidden = false; files.innerHTML = '';
      const made = [];
      try {
        for (let i = 0; i < jobs.length; i++) {
          const j = jobs[i], base = i / jobs.length, part = 1 / jobs.length;
          const setP = v => bar.style.width = Math.round((base + v * part) * 100) + '%';
          setP(0.02);
          const r = await engine.render({ from, to, trackId: j.trackId, onProgress: v => setP(v * 0.6) });
          let pk = 0; for (const c of r.channels) for (let k = 0; k < c.length; k++) { const v = Math.abs(c[k]); if (v > pk) pk = v; }
          if (norm && pk > 0) { const g = Math.pow(10, -1 / 20) / pk; for (const c of r.channels) for (let k = 0; k < c.length; k++) c[k] *= g; }
          else if (pk > 1) { for (const c of r.channels) for (let k = 0; k < c.length; k++) c[k] = Math.max(-1, Math.min(1, c[k])); }
          let blob, ext;
          if (fmt.startsWith('wav')) { blob = encodeWav(r.channels, r.sr, fmt === 'wav16' ? 16 : 24); ext = 'wav'; }
          else { blob = await encodeMp3(r.channels, r.sr, +fmt.split('-')[1], v => setP(0.6 + v * 0.4)); ext = 'mp3'; }
          setP(1);
          const name = safeName(p.name) + (j.name ? ' - ' + safeName(j.name) : '') + '.' + ext;
          made.push({ blob, name });
          files.insertAdjacentHTML('beforeend', `<div class="file-row"><span>${esc(name)} · ${fmtSize(blob.size)}</span><span><button data-i="${made.length - 1}" data-do="save">Save</button>${navigator.canShare ? ` <button data-i="${made.length - 1}" data-do="share">Share</button>` : ''}</span></div>`);
        }
        if (made.length === 1) download(made[0].blob, made[0].name);
        files.insertAdjacentHTML('afterbegin', `<p>${made.length === 1 ? 'Your file is saved to your downloads. Use Save again if it did not appear.' : 'Tap Save on each file.'}</p>`);
      } catch (e) { files.insertAdjacentHTML('beforeend', `<p>Export failed: ${esc(e.message || e)}</p>`); }
      go.disabled = false;
      files.onclick = async ev => {
        const btn = ev.target.closest('[data-i]'); if (!btn) return;
        const f = made[+btn.dataset.i];
        if (btn.dataset.do === 'save') download(f.blob, f.name);
        else { try { const file = new File([f.blob], f.name, { type: f.blob.type }); if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: f.name }); else download(f.blob, f.name); } catch {} }
      };
    };
  });
}

// ---------- animation loop: playhead, meters, tuner ----------
const tmp = new Float32Array(1024);
function stripPeak(s) { s.an.getFloatTimeDomainData(tmp); let m = 0; for (let i = 0; i < tmp.length; i++) { const v = Math.abs(tmp[i]); if (v > m) m = v; } return m; }
function frame() {
  requestAnimationFrame(frame);
  if (!S.p || $('studio').hidden) return;
  const playing = engine.playing;
  if (playing) {
    const pos = engine.position, w = viewW();
    const x = tx(pos);
    if (!drag && (x > w - 40 || x < 0) && pos >= 0) { S.left = Math.max(0, pos - 40 / S.pps); hs.scrollLeft = S.left * S.pps; }
    const need = totalSec() * S.pps; if (parseFloat($('hspace').style.width) < need) $('hspace').style.width = need + 'px';
    S.dirty = true;
  }
  if (S.dirty) { draw(); S.dirty = false; }
  const pos = playing ? engine.position : engine.pos;
  $('clockBars').textContent = barsBeats(pos); $('clockTime').textContent = fmtTime(pos);
  // input meter
  const pk = S.inPeak; S.inPeak *= 0.92;
  $('inMeter').style.width = Math.min(100, Math.max(0, (20 * Math.log10(pk + 1e-6) + 60) / 60 * 100)) + '%';
  if (S.clipHold > 0) S.clipHold--;
  $('inClip').className = S.clipHold > 0 ? 'clip' : '';
  // track meters
  if (engine.ctx) {
    for (const el of document.querySelectorAll('.head')) {
      const s = engine.strips.get(el.dataset.id); if (!s) continue;
      const m = stripPeak(s), db = 20 * Math.log10(m + 1e-6);
      const i = el.querySelector('.meter i'); i.style.height = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
      i.style.background = m > 0.98 ? '#ff4747' : m > 0.7 ? '#f3c14b' : '#7fd67a';
    }
    const ml = $('mLevel');
    if (ml && engine.buses) { engine.buses.master.an.getFloatTimeDomainData(tmp); let m = 0; for (let i = 0; i < 1024; i++) m = Math.max(m, Math.abs(tmp[i])); ml.textContent = m < 0.001 ? '−∞' : (20 * Math.log10(m)).toFixed(1) + ' dB'; }
    const gr = $('grVal'); const t = curTrack();
    if (gr && t) { const s = engine.strips.get(t.id); if (s) gr.textContent = Math.abs(s.comp.reduction || 0).toFixed(1) + ' dB'; }
  }
  // tuner
  if ($('tuner')) {
    const d = S.pitch, fresh = d && performance.now() - S.pitchT < 300;
    if (fresh && d.f0 > 0) {
      const midi = 69 + 12 * Math.log2(d.f0 / 440), cents = (midi - d.target) * 100;
      $('tnNote').textContent = KEYS[((d.target % 12) + 12) % 12];
      $('tnNeedle').style.left = Math.max(0, Math.min(100, 50 + cents)) + '%';
      $('tnInfo').textContent = (cents >= 0 ? '+' : '') + Math.round(cents) + ' cents';
    } else if (!fresh) {
      $('tnNote').textContent = '–'; $('tnNeedle').style.left = '50%';
      const t = curTrack();
      $('tnInfo').textContent = t && !t.fx.tune.on ? 'Turn autotune on to see your pitch' : (t && S.p.armed !== t.id) ? 'Arm this track (R) to see your pitch' : 'Sing with Hear me or Record on';
    }
  }
}
requestAnimationFrame(frame);

// ---------- app start, saving, updates ----------
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); else checkUpdate(); });
window.addEventListener('beforeunload', e => { saveNow(); if (engine.recording) { e.preventDefault(); e.returnValue = ''; } });
async function checkUpdate() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const j = await r.json();
    if (j.v > APP_V) {
      if (!engine.playing && !engine.recording && $('studio').hidden) location.reload();
      else $('updateBar').hidden = false;
    }
  } catch {}
}
$('updateNow').onclick = async () => { if (engine.recording) await finishRecording(); await saveNow(); location.reload(); };
setInterval(checkUpdate, 3 * 60 * 1000);
setTimeout(checkUpdate, 4000);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
$('verLabel').textContent = 'version ' + APP_V;
loadSettings();
renderLibrary();
// expose for testing in the browser console
window.__vb = { engine, S };
