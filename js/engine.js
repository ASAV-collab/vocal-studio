// Audio engine: mixer strips, buses, transport, recording, metronome and offline rendering.
import { getAudio } from './store.js';

export const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const SCALE_NAMES = {
  major: 'Major', minor: 'Minor', harmonic: 'Harmonic minor', pentmaj: 'Major pentatonic',
  pentmin: 'Minor pentatonic', blues: 'Blues', dorian: 'Dorian', mixolydian: 'Mixolydian', chromatic: 'Chromatic (all notes)',
};
export const tuneLatency = sr => (Math.ceil(2.5 * sr / 80) + 128) / sr;
export const dbToGain = db => db <= -60 ? 0 : Math.pow(10, db / 20);
const WORKLET_URL = new URL('./worklets.js', import.meta.url);

export function defaultFx(type) {
  const v = type === 'vocal';
  return {
    gate: { on: false, thr: -50, range: 30 },
    deess: { on: false, thr: -30, freq: 6000 },
    tune: { on: false, speed: 20, amount: 100, transpose: 0 },
    eq: { on: v, hpf: v ? 80 : 20, low: { f: 200, g: 0 }, mid: { f: 800, g: 0, q: 1 }, pres: { f: 4000, g: 0, q: 1 }, high: { f: 10000, g: 0 } },
    comp: { on: v, thr: -20, ratio: 3, atk: 8, rel: 150, makeup: 0 },
  };
}

export const PRESETS = {
  natural: { name: 'Natural', fx: { gate: { on: false }, deess: { on: false }, tune: { on: false }, eq: { on: true, hpf: 80, low: { g: 0 }, mid: { g: 0 }, pres: { g: 1, f: 4000 }, high: { g: 1, f: 10000 } }, comp: { on: true, thr: -18, ratio: 2.5, atk: 10, rel: 150, makeup: 0 } }, sends: { reverb: 0.15, delay: 0 } },
  pop: { name: 'Pop shine', fx: { gate: { on: true, thr: -52, range: 20 }, deess: { on: true, thr: -30, freq: 6500 }, tune: { on: true, speed: 25, amount: 80 }, eq: { on: true, hpf: 100, low: { g: -2, f: 250 }, mid: { g: -1.5, f: 600, q: 1 }, pres: { g: 3, f: 4500, q: 0.9 }, high: { g: 4, f: 11000 } }, comp: { on: true, thr: -22, ratio: 4, atk: 5, rel: 120, makeup: 0 } }, sends: { reverb: 0.25, delay: 0.12 } },
  rap: { name: 'Rap upfront', fx: { gate: { on: true, thr: -48, range: 30 }, deess: { on: true, thr: -28, freq: 6000 }, tune: { on: false }, eq: { on: true, hpf: 90, low: { g: 1, f: 180 }, mid: { g: -2, f: 400, q: 1.2 }, pres: { g: 3, f: 3500, q: 1 }, high: { g: 2, f: 9000 } }, comp: { on: true, thr: -24, ratio: 5, atk: 3, rel: 90, makeup: 1 } }, sends: { reverb: 0.06, delay: 0.05 } },
  hardtune: { name: 'Hard autotune', fx: { gate: { on: true, thr: -50, range: 30 }, deess: { on: true, thr: -30, freq: 6500 }, tune: { on: true, speed: 0, amount: 100 }, eq: { on: true, hpf: 120, low: { g: -2, f: 250 }, mid: { g: -1, f: 700, q: 1 }, pres: { g: 3, f: 4000, q: 1 }, high: { g: 4, f: 10000 } }, comp: { on: true, thr: -22, ratio: 4, atk: 5, rel: 120, makeup: 0 } }, sends: { reverb: 0.2, delay: 0.15 } },
  rnb: { name: 'Warm R&B', fx: { gate: { on: false }, deess: { on: true, thr: -32, freq: 6000 }, tune: { on: true, speed: 45, amount: 60 }, eq: { on: true, hpf: 70, low: { g: 2, f: 220 }, mid: { g: -1, f: 900, q: 1 }, pres: { g: 1.5, f: 3000, q: 0.8 }, high: { g: 2, f: 12000 } }, comp: { on: true, thr: -20, ratio: 3, atk: 12, rel: 200, makeup: 0 } }, sends: { reverb: 0.35, delay: 0.1 } },
  lofi: { name: 'Lo-fi phone', fx: { gate: { on: false }, deess: { on: false }, tune: { on: false }, eq: { on: true, hpf: 400, low: { g: -6, f: 500 }, mid: { g: 6, f: 1500, q: 0.8 }, pres: { g: 2, f: 2500, q: 1 }, high: { g: -18, f: 4000 } }, comp: { on: true, thr: -26, ratio: 6, atk: 5, rel: 100, makeup: 2 } }, sends: { reverb: 0.05, delay: 0 } },
};

// deep merge for presets
export function mergeFx(base, over) {
  for (const k in over) {
    if (over[k] && typeof over[k] === 'object' && !Array.isArray(over[k])) { base[k] = base[k] || {}; mergeFx(base[k], over[k]); }
    else base[k] = over[k];
  }
  return base;
}

function makeIR(ctx, type, decay) {
  const sr = ctx.sampleRate, len = Math.max(1, Math.floor(sr * decay));
  const b = ctx.createBuffer(2, len, sr);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x3fffffff - 1; };
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let lp = 0;
    const damp = type === 'hall' ? 0.35 : type === 'plate' ? 0.15 : 0.5;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, type === 'plate' ? 2 : type === 'hall' ? 2.6 : 3.2);
      const n = rnd();
      const k = damp * t; // darker as it decays
      lp = lp + (n - lp) * (1 - k);
      d[i] = lp * env;
    }
    if (type === 'room') {
      for (let r = 0; r < 8; r++) { const at = Math.floor(sr * (0.004 + 0.006 * r + 0.002 * c)); if (at < len) d[at] += (0.6 - r * 0.06) * (r % 2 ? -1 : 1); }
    }
  }
  return b;
}

export const REVERB_TYPES = { room: 'Vocal booth', plate: 'Plate', hall: 'Hall' };
export const DELAY_DIVS = { '1/4': 1, '1/8': 0.5, '1/8d': 0.75, '1/16': 0.25, '1/2': 2 };

function buildBuses(ctx, p) {
  const master = { input: ctx.createGain(), lim: ctx.createDynamicsCompressor(), out: ctx.createGain(), an: ctx.createAnalyser() };
  master.an.fftSize = 2048;
  master.input.connect(master.lim); master.lim.connect(master.out); master.out.connect(master.an); master.an.connect(ctx.destination);
  const reverb = { input: ctx.createGain(), pre: ctx.createDelay(0.5), conv: ctx.createConvolver(), ret: ctx.createGain(), type: null, decay: 0 };
  reverb.input.connect(reverb.pre); reverb.pre.connect(reverb.conv); reverb.conv.connect(reverb.ret); reverb.ret.connect(master.input);
  const delay = { input: ctx.createGain(), node: ctx.createDelay(4), fb: ctx.createGain(), lp: ctx.createBiquadFilter(), hp: ctx.createBiquadFilter(), ret: ctx.createGain() };
  delay.lp.type = 'lowpass'; delay.lp.frequency.value = 5000; delay.hp.type = 'highpass'; delay.hp.frequency.value = 200;
  delay.input.connect(delay.hp); delay.hp.connect(delay.node); delay.node.connect(delay.lp); delay.lp.connect(delay.fb); delay.fb.connect(delay.node);
  delay.lp.connect(delay.ret); delay.ret.connect(master.input);
  const b = { master, reverb, delay };
  updateBuses(ctx, b, p, true);
  return b;
}

function setP(param, v, ctx, now) { if (now) param.value = v; else param.setTargetAtTime(v, ctx.currentTime, 0.02); }

function updateBuses(ctx, b, p, now) {
  const m = p.master;
  setP(b.master.out.gain, dbToGain(m.vol), ctx, now);
  const L = b.master.lim;
  if (m.limiter) { L.threshold.value = -2; L.knee.value = 0; L.ratio.value = 20; L.attack.value = 0.002; L.release.value = 0.12; }
  else { L.threshold.value = 0; L.knee.value = 0; L.ratio.value = 1; }
  if (b.reverb.type !== m.reverb.type || b.reverb.decay !== m.reverb.decay) {
    b.reverb.conv.buffer = makeIR(ctx, m.reverb.type, m.reverb.decay);
    b.reverb.type = m.reverb.type; b.reverb.decay = m.reverb.decay;
  }
  setP(b.reverb.pre.delayTime, m.reverb.pre / 1000, ctx, now);
  setP(b.reverb.ret.gain, m.reverb.level, ctx, now);
  const beat = 60 / p.bpm;
  setP(b.delay.node.delayTime, Math.min(3.9, beat * (DELAY_DIVS[m.delay.div] || 0.5)), ctx, now);
  setP(b.delay.fb.gain, m.delay.feedback, ctx, now);
  setP(b.delay.ret.gain, m.delay.level, ctx, now);
}

class Strip {
  constructor(ctx, buses, track, useWorklets = true) {
    this.ctx = ctx; this.type = track.type;
    const c = ctx;
    this.input = c.createGain();
    let head = this.input;
    if (track.type === 'vocal' && useWorklets) {
      this.dyn = new AudioWorkletNode(c, 'vs-dyn', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
      this.tune = new AudioWorkletNode(c, 'vs-tune', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
      head.connect(this.dyn); this.dyn.connect(this.tune); head = this.tune;
    }
    const bq = (type) => { const f = c.createBiquadFilter(); f.type = type; return f; };
    this.hpf = bq('highpass'); this.low = bq('lowshelf'); this.mid = bq('peaking'); this.pres = bq('peaking'); this.high = bq('highshelf');
    this.comp = c.createDynamicsCompressor(); this.makeup = c.createGain();
    this.fader = c.createGain(); this.pan = c.createStereoPanner();
    this.sendR = c.createGain(); this.sendD = c.createGain();
    this.an = c.createAnalyser(); this.an.fftSize = 1024;
    head.connect(this.hpf); this.hpf.connect(this.low); this.low.connect(this.mid); this.mid.connect(this.pres); this.pres.connect(this.high);
    this.high.connect(this.comp); this.comp.connect(this.makeup); this.makeup.connect(this.fader); this.fader.connect(this.pan);
    this.pan.connect(buses.master.input); this.pan.connect(this.sendR); this.pan.connect(this.sendD); this.pan.connect(this.an);
    this.sendR.connect(buses.reverb.input); this.sendD.connect(buses.delay.input);
    this.tuneOn = false;
  }
  update(t, p, audible, now) {
    const c = this.ctx, fx = t.fx;
    if (this.dyn) {
      this.dyn.port.postMessage({ gateOn: fx.gate.on, gateThr: fx.gate.thr, gateRange: fx.gate.range, deOn: fx.deess.on, deThr: fx.deess.thr, deFreq: fx.deess.freq });
      this.tune.port.postMessage({ on: fx.tune.on, key: p.key, scale: p.scale, speed: fx.tune.speed, amount: fx.tune.amount / 100, transpose: fx.tune.transpose });
      this.tuneOn = !!fx.tune.on;
    }
    const e = fx.eq, on = e.on;
    setP(this.hpf.frequency, on ? e.hpf : 10, c, now); this.hpf.Q.value = 0.707;
    setP(this.low.frequency, e.low.f, c, now); setP(this.low.gain, on ? e.low.g : 0, c, now);
    setP(this.mid.frequency, e.mid.f, c, now); setP(this.mid.gain, on ? e.mid.g : 0, c, now); this.mid.Q.value = e.mid.q || 1;
    setP(this.pres.frequency, e.pres.f, c, now); setP(this.pres.gain, on ? e.pres.g : 0, c, now); this.pres.Q.value = e.pres.q || 1;
    setP(this.high.frequency, e.high.f, c, now); setP(this.high.gain, on ? e.high.g : 0, c, now);
    const k = fx.comp;
    if (k.on) { this.comp.threshold.value = k.thr; this.comp.ratio.value = k.ratio; this.comp.attack.value = k.atk / 1000; this.comp.release.value = k.rel / 1000; this.comp.knee.value = 6; }
    else { this.comp.threshold.value = 0; this.comp.ratio.value = 1; this.comp.knee.value = 0; }
    setP(this.makeup.gain, k.on ? dbToGain(k.makeup) : 1, c, now);
    setP(this.fader.gain, audible ? dbToGain(t.vol) : 0, c, now);
    setP(this.pan.pan, t.pan, c, now);
    setP(this.sendR.gain, t.sends.reverb, c, now);
    setP(this.sendD.gain, t.sends.delay, c, now);
  }
  latency() { return this.tuneOn ? tuneLatency(this.ctx.sampleRate) : 0; }
  disconnect() { try { this.input.disconnect(); this.pan.disconnect(); this.sendR.disconnect(); this.sendD.disconnect(); } catch {} }
}

// Parts of each clip that are heard: later clips on a track cover earlier ones (newest take wins).
export function visibleSegments(track) {
  const clips = track.clips.filter(c => !c.muted);
  const out = [];
  for (let i = 0; i < clips.length; i++) {
    let segs = [[clips[i].start, clips[i].start + clips[i].dur]];
    for (let j = i + 1; j < clips.length; j++) {
      const a = clips[j].start, b = a + clips[j].dur;
      segs = segs.flatMap(([s, e]) => (b <= s || a >= e) ? [[s, e]] : [...(a > s ? [[s, a]] : []), ...(b < e ? [[b, e]] : [])]);
    }
    for (const [s, e] of segs) if (e - s > 0.002) out.push({ clip: clips[i], s, e });
  }
  return out;
}

export function audibleMap(p) {
  const anySolo = p.tracks.some(t => t.solo);
  const m = new Map();
  for (const t of p.tracks) m.set(t.id, !t.mute && (!anySolo || t.solo));
  return m;
}

export function songEnd(p) {
  let e = 0;
  for (const t of p.tracks) for (const c of t.clips) e = Math.max(e, c.start + c.dur);
  return e;
}

export function computePeaks(buf, bucket = 128) {
  const n = Math.ceil(buf.length / bucket), out = new Float32Array(n);
  const chs = []; for (let c = 0; c < buf.numberOfChannels; c++) chs.push(buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let m = 0; const a = i * bucket, b = Math.min(buf.length, a + bucket);
    for (const d of chs) for (let j = a; j < b; j++) { const v = d[j] < 0 ? -d[j] : d[j]; if (v > m) m = v; }
    out[i] = m;
  }
  return out;
}

// schedule one visible piece of a clip
function schedulePiece(ctx, dest, buf, seg, songPos0, ctxT0, segEnd, lat, list, minWhen) {
  const { clip, s, e } = seg;
  const a = Math.max(s, songPos0), b = Math.min(e, segEnd);
  if (b - a < 0.001) return;
  let when = ctxT0 + (a - songPos0) - lat;
  let off = clip.offset + (a - clip.start);
  let dur = b - a;
  let cut = 0;
  if (when < minWhen) { cut = minWhen - when; when = minWhen; off += cut; dur -= cut; if (dur <= 0.001) return; }
  if (off >= buf.duration) return;
  const src = ctx.createBufferSource(); src.buffer = buf;
  const g = ctx.createGain();
  src.connect(g); g.connect(dest);
  const gain = dbToGain(clip.gain || 0);
  const fiFull = a === clip.start && cut === 0;
  const foFull = Math.abs(b - (clip.start + clip.dur)) < 1e-6;
  const fi = fiFull ? (clip.fadeIn || 0) : (a === s && s > clip.start ? 0.006 : 0.003);
  const fo = foFull ? (clip.fadeOut || 0) : 0.006;
  const gp = g.gain;
  if (fi > 0.0005) { gp.setValueAtTime(0, when); gp.linearRampToValueAtTime(gain, when + Math.min(fi, dur / 2)); }
  else gp.setValueAtTime(gain, when);
  if (fo > 0.0005) { const t = when + dur - Math.min(fo, dur / 2); gp.setValueAtTime(gain, Math.max(when, t)); gp.linearRampToValueAtTime(0, when + dur); }
  src.start(when, off, dur);
  list.add(src);
  src.onended = () => list.delete(src);
}

export class Engine {
  constructor() {
    this.ctx = null; this.p = null; this.strips = new Map(); this.buffers = new Map(); this.peaks = new Map();
    this.playing = false; this.recording = false; this.pos = 0; this.sources = new Set();
    this.timer = null; this.onTick = null; this.onState = null; this.onInputLevel = null; this.onPitch = null;
    this.mic = null; this.monitor = false; this.armedId = null;
    this.settings = { inputGain: 0, latencyMs: 0, deviceId: '', metVol: 0.6 };
  }
  async init() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); return; }
    this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    await this.ctx.audioWorklet.addModule(WORKLET_URL);
    this.metGain = this.ctx.createGain(); this.metGain.gain.value = this.settings.metVol; this.metGain.connect(this.ctx.destination);
    if (this.p) { this.buses = buildBuses(this.ctx, this.p); this.sync(true); }
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }
  get sampleRate() { return this.ctx ? this.ctx.sampleRate : 48000; }

  setProject(p) {
    this.stop();
    for (const s of this.strips.values()) s.disconnect();
    this.strips.clear();
    if (this.buses) { try { this.buses.master.an.disconnect(); } catch {} }
    this.p = p; this.pos = 0;
    if (this.ctx) this.buses = buildBuses(this.ctx, p);
    this.sync(true);
  }
  // make strips match the project's tracks and settings
  sync(now = false) {
    if (!this.ctx || !this.p) return;
    const p = this.p, aud = audibleMap(p), ids = new Set();
    for (const t of p.tracks) {
      ids.add(t.id);
      let s = this.strips.get(t.id);
      if (!s) {
        s = new Strip(this.ctx, this.buses, t); this.strips.set(t.id, s);
        const id = t.id;
        if (s.tune) s.tune.port.onmessage = e => this.onPitch?.(id, e.data);
      }
      s.update(t, p, aud.get(t.id), now);
    }
    for (const [id, s] of this.strips) if (!ids.has(id)) { s.disconnect(); this.strips.delete(id); }
    updateBuses(this.ctx, this.buses, p, now);
    this.routeMonitor();
    for (const [id, s] of this.strips) if (s.tune) s.tune.port.postMessage({ report: id === this.armedId });
  }

  async loadBuffer(id) {
    if (this.buffers.has(id)) return this.buffers.get(id);
    const rec = await getAudio(id);
    if (!rec) return null;
    const buf = new AudioBuffer({ numberOfChannels: rec.channels.length, length: rec.channels[0].length, sampleRate: rec.sr });
    rec.channels.forEach((d, i) => buf.copyToChannel(d, i));
    this.buffers.set(id, buf);
    this.peaks.set(id, computePeaks(buf));
    return buf;
  }
  addBuffer(id, buf) { this.buffers.set(id, buf); this.peaks.set(id, computePeaks(buf)); }
  async preload(p) {
    const ids = new Set(); for (const t of p.tracks) for (const c of t.clips) ids.add(c.audioId);
    await Promise.all([...ids].map(id => this.loadBuffer(id)));
  }

  // ---------- transport ----------
  get position() {
    if (!this.playing) return this.pos;
    const ctx = this.ctx;
    const outLat = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
    const t = ctx.currentTime - outLat;
    return Math.max(this.segStartSong, this.segStartSong + (t - this.segStartCtx));
  }
  seek(sec) {
    sec = Math.max(0, sec);
    if (this.recording) return;
    if (this.playing) { this.stopSources(); this.startTransport(sec); }
    else this.pos = sec;
  }
  stopSources(at) {
    for (const s of this.sources) { try { s.stop(at); } catch {} }
    this.sources.clear();
  }
  scheduleSegment(songPos0, ctxT0, segEnd) {
    const p = this.p, ctx = this.ctx;
    const minWhen = ctx.currentTime + 0.005;
    for (const t of p.tracks) {
      const strip = this.strips.get(t.id); if (!strip) continue;
      const lat = strip.latency();
      for (const seg of visibleSegments(t)) {
        const buf = this.buffers.get(seg.clip.audioId); if (!buf) continue;
        schedulePiece(ctx, strip.input, buf, seg, songPos0, ctxT0, segEnd, lat, this.sources, minWhen);
      }
    }
  }
  startTransport(songPos, ctxStart, opts = {}) {
    const ctx = this.ctx, p = this.p;
    this.playing = true;
    const t0 = ctxStart ?? ctx.currentTime + 0.1;
    this.segStartSong = songPos; this.segStartCtx = t0;
    const loop = p.loop;
    this.looping = !opts.recording && loop.on && loop.end - loop.start > 0.1 && songPos < loop.end;
    this.segEndSong = this.looping ? loop.end : Infinity;
    this.scheduleSegment(songPos, t0, this.segEndSong);
    this.countInEnd = opts.countInEnd ?? -Infinity; // song time when count-in ends
    const beat = 60 / p.bpm;
    this.nextBeat = Math.ceil(songPos / beat - 1e-6);
    clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 25);
    this.onState?.();
  }
  play() {
    if (this.playing || !this.ctx) return;
    let from = this.pos;
    const end = songEnd(this.p);
    if (this.p.loop.on && (from >= this.p.loop.end || from < this.p.loop.start - 30)) from = this.p.loop.start;
    else if (end > 0 && from >= end && !this.p.loop.on) from = 0;
    this.startTransport(from);
  }
  stop() {
    if (!this.playing || this.recording) return; // recordings are finished by the UI with stopRecording()
    this.pos = Math.max(0, this.position);
    this.playing = false;
    clearInterval(this.timer);
    this.stopSources();
    this.onState?.();
  }
  click(when, accent) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(accent ? 1 : 0.6, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
    o.connect(g); g.connect(this.metGain); o.start(when); o.stop(when + 0.08);
  }
  tick() {
    if (!this.playing) return;
    const ctx = this.ctx, p = this.p, now = ctx.currentTime, ahead = 0.2;
    const beat = 60 / p.bpm, bpb = p.beats || 4;
    // metronome & count-in
    for (let guard = 0; guard < 16; guard++) {
      const songT = this.nextBeat * beat;
      if (songT >= this.segEndSong - 1e-6) break;
      const when = this.segStartCtx + (songT - this.segStartSong);
      if (when > now + ahead) break;
      const inCount = songT < this.countInEnd - 1e-6;
      if ((p.metronome || inCount) && when >= now - 0.01) this.click(when, ((this.nextBeat % bpb) + bpb) % bpb === 0);
      this.nextBeat++;
    }
    // looping
    if (this.looping && this.segStartCtx + (this.segEndSong - this.segStartSong) < now + ahead) {
      const newCtx = this.segStartCtx + (this.segEndSong - this.segStartSong);
      const loop = p.loop;
      this.segStartSong = loop.start; this.segStartCtx = newCtx; this.segEndSong = loop.end;
      this.scheduleSegment(loop.start, newCtx, loop.end);
      this.nextBeat = Math.ceil(loop.start / beat - 1e-6);
    }
    // auto stop at end of song when not recording or looping
    if (!this.recording && !this.looping) {
      const end = songEnd(p);
      if (end > 0 && this.position > end + 0.5) this.stop();
    }
    this.onTick?.();
  }

  // ---------- input / monitoring / recording ----------
  async ensureMic() {
    await this.init();
    const want = this.settings.deviceId || '';
    if (this.mic && this.mic.deviceId === want && this.mic.stream.active) return this.mic;
    this.closeMic();
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } };
    if (want) audio.deviceId = { exact: want };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (e) { if (want) { this.settings.deviceId = ''; stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); } else throw e; }
    const ctx = this.ctx;
    const src = ctx.createMediaStreamSource(stream);
    const trim = ctx.createGain(); trim.gain.value = dbToGain(this.settings.inputGain);
    const mono = ctx.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'speakers';
    const rec = new AudioWorkletNode(ctx, 'vs-rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
    const sink = ctx.createGain(); sink.gain.value = 0;
    src.connect(mono); mono.connect(trim); trim.connect(rec); rec.connect(sink); sink.connect(ctx.destination);
    const track = stream.getAudioTracks()[0];
    const st = track.getSettings ? track.getSettings() : {};
    this.mic = { stream, src, trim, rec, sink, deviceId: want, inLatency: typeof st.latency === 'number' ? st.latency : 0.01, label: track.label };
    rec.port.onmessage = e => this.onRecMsg(e.data);
    track.onended = () => { this.mic = null; this.onState?.(); };
    this.routeMonitor();
    return this.mic;
  }
  closeMic() {
    if (!this.mic) return;
    try { this.mic.stream.getTracks().forEach(t => t.stop()); this.mic.src.disconnect(); this.mic.trim.disconnect(); this.mic.rec.disconnect(); } catch {}
    this.mic = null;
  }
  setInputGain(db) { this.settings.inputGain = db; if (this.mic) this.mic.trim.gain.value = dbToGain(db); }
  setArmed(id) { this.armedId = id; this.routeMonitor(); for (const [tid, s] of this.strips) if (s.tune) s.tune.port.postMessage({ report: tid === id }); }
  setMonitor(on) { this.monitor = on; this.routeMonitor(); }
  routeMonitor() {
    if (!this.mic) return;
    try { this.mic.trim.disconnect(); } catch {}
    this.mic.trim.connect(this.mic.rec);
    const s = this.strips.get(this.armedId);
    if (this.monitor && s) this.mic.trim.connect(s.input);
  }
  onRecMsg(d) {
    if (d.peak != null) { this.onInputLevel?.(d.peak); return; }
    if (d.chunk) { if (this.recChunks) this.recChunks.push(d.chunk); return; }
    if (d.done && this.recResolve) { const r = this.recResolve; this.recResolve = null; r(); }
  }
  totalLatency() {
    const ctx = this.ctx;
    const auto = (ctx.baseLatency || 0) + (ctx.outputLatency || 0) + (this.mic ? this.mic.inLatency : 0.01);
    if (this.settings.measuredMs > 0) return this.settings.measuredMs / 1000 + (this.settings.latencyMs || 0) / 1000;
    return Math.max(0, auto + (this.settings.latencyMs || 0) / 1000);
  }
  async record({ countInBars = 1, from }) {
    if (this.recording) return;
    await this.ensureMic();
    if (this.playing) { this.pos = this.position; this.playing = false; clearInterval(this.timer); this.stopSources(); }
    const ctx = this.ctx, p = this.p;
    const bar = (60 / p.bpm) * (p.beats || 4);
    const startSong = from ?? this.pos;
    const pre = countInBars * bar;
    const ctxStart = ctx.currentTime + 0.15;
    this.recStartCtx = ctxStart + pre; this.recStartSong = startSong;
    this.recChunks = [];
    this.recording = true;
    this.mic.rec.port.postMessage({ cmd: 'start', frame: Math.round(this.recStartCtx * ctx.sampleRate) });
    this.startTransport(startSong - pre, ctxStart, { recording: true, countInEnd: startSong });
  }
  async stopRecording() {
    if (!this.recording) return null;
    const ctx = this.ctx;
    const stopFrame = Math.round(ctx.currentTime * ctx.sampleRate);
    const donePromise = new Promise(r => { this.recResolve = r; });
    this.mic.rec.port.postMessage({ cmd: 'stop', frame: stopFrame });
    await Promise.race([donePromise, new Promise(r => setTimeout(r, 1500))]);
    this.recResolve = null;
    this.recording = false;
    const endSong = this.recStartSong + Math.max(0, ctx.currentTime - this.recStartCtx);
    this.pos = Math.max(0, this.position);
    this.playing = false; clearInterval(this.timer); this.stopSources();
    this.mic.rec.port.postMessage({ cmd: 'cancel' });
    const chunks = this.recChunks || []; this.recChunks = null;
    let len = 0; for (const c of chunks) len += c.length;
    const lat = Math.round(this.totalLatency() * ctx.sampleRate);
    const keep = len - lat;
    this.onState?.();
    if (keep < ctx.sampleRate * 0.1) return { empty: true, startSong: this.recStartSong };
    const data = new Float32Array(keep);
    let w = -lat;
    for (const c of chunks) {
      for (let i = 0; i < c.length; i++, w++) if (w >= 0) data[w] = c[i];
    }
    return { data, sr: ctx.sampleRate, startSong: this.recStartSong, endSong };
  }
  // Plays clicks through the speakers and listens with the mic to measure round-trip delay.
  async measureLatency() {
    await this.ensureMic();
    const ctx = this.ctx, sr = ctx.sampleRate;
    const n = 6, gap = 0.5, t0 = ctx.currentTime + 0.3;
    this.recChunks = [];
    this.mic.rec.port.postMessage({ cmd: 'start', frame: Math.round(t0 * sr) });
    const g = ctx.createGain(); g.gain.value = 0.9; g.connect(ctx.destination);
    for (let i = 0; i < n; i++) {
      const w = t0 + i * gap, o = ctx.createOscillator(), e = ctx.createGain();
      o.type = 'square'; o.frequency.value = 2000;
      e.gain.setValueAtTime(1, w); e.gain.exponentialRampToValueAtTime(0.001, w + 0.01);
      o.connect(e); e.connect(g); o.start(w); o.stop(w + 0.012);
    }
    const stopAt = t0 + n * gap + 0.2;
    await new Promise(r => setTimeout(r, (stopAt - ctx.currentTime) * 1000 + 50));
    const done = new Promise(r => { this.recResolve = r; });
    this.mic.rec.port.postMessage({ cmd: 'stop', frame: Math.round(ctx.currentTime * sr) });
    await Promise.race([done, new Promise(r => setTimeout(r, 1500))]);
    const chunks = this.recChunks; this.recChunks = null;
    let len = 0; for (const c of chunks) len += c.length;
    const d = new Float32Array(len); let o = 0; for (const c of chunks) { d.set(c, o); o += c.length; }
    let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
    if (peak < 0.02) return { ok: false, reason: 'quiet' };
    const thr = peak * 0.35, found = [];
    for (let i = 0; i < n; i++) {
      const a = Math.round(i * gap * sr), b = Math.min(len, a + Math.round(gap * 0.9 * sr));
      for (let j = a; j < b; j++) if (Math.abs(d[j]) > thr) { found.push((j - a) / sr); break; }
    }
    if (found.length < 3) return { ok: false, reason: 'unclear' };
    if (found.some(f => f < 0.003)) return { ok: false, reason: 'noisy' };
    found.sort((x, y) => x - y);
    const med = found[Math.floor(found.length / 2)];
    const spread = found[found.length - 1] - found[0];
    if (spread > 0.03) return { ok: false, reason: 'unclear' };
    return { ok: true, ms: Math.round(med * 1000) };
  }

  // ---------- offline render ----------
  async render({ from, to, trackId = null, tail = 2.5, onProgress }) {
    const p = this.p;
    const sr = this.sampleRate;
    const len = Math.max(1, Math.ceil((to - from + tail) * sr));
    const oc = new OfflineAudioContext(2, len, sr);
    let wk = true;
    try { await oc.audioWorklet.addModule(WORKLET_URL); } catch { wk = false; }
    const buses = buildBuses(oc, p);
    const aud = audibleMap(p);
    const tracks = trackId ? p.tracks.filter(t => t.id === trackId) : p.tracks.filter(t => aud.get(t.id));
    const list = new Set();
    for (const t of tracks) {
      const s = new Strip(oc, buses, t, wk);
      s.update(t, p, true, true);
      const lat = s.latency();
      for (const seg of visibleSegments(t)) {
        const buf = await this.loadBuffer(seg.clip.audioId); if (!buf) continue;
        schedulePiece(oc, s.input, buf, seg, from, 0, to, lat, list, 0);
      }
    }
    onProgress?.(0.1);
    const out = await oc.startRendering();
    onProgress?.(0.9);
    // trim silent tail but keep the full song range
    const minLen = Math.ceil((to - from) * sr);
    let last = minLen;
    const L = out.getChannelData(0), R = out.getChannelData(1);
    for (let i = out.length - 1; i >= minLen; i--) if (Math.abs(L[i]) > 0.00003 || Math.abs(R[i]) > 0.00003) { last = i + 1; break; }
    const fadeN = Math.min(Math.round(sr * 0.05), last);
    const chans = [L.slice(0, last), R.slice(0, last)];
    if (last > minLen) for (const c of chans) for (let i = 0; i < fadeN; i++) c[last - 1 - i] *= i / fadeN;
    return { channels: chans, sr };
  }
}
