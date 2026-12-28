// Audio worklet processors for Vocal Booth.
// vs-tune : real-time pitch correction (autotune) with key/scale, speed, amount, transpose
// vs-dyn  : noise gate + de-esser
// vs-rec  : sample-accurate recorder + input level meter

const SCALES = {
  chromatic: [0,1,2,3,4,5,6,7,8,9,10,11],
  major: [0,2,4,5,7,9,11],
  minor: [0,2,3,5,7,8,10],
  harmonic: [0,2,3,5,7,8,11],
  pentmaj: [0,2,4,7,9],
  pentmin: [0,3,5,7,10],
  blues: [0,3,5,6,7,10],
  dorian: [0,2,3,5,7,9,10],
  mixolydian: [0,2,4,5,7,9,10],
};

// Latency (in samples) the tuner adds. Must match tuneLatency() in engine.js.
function tuneDelay(sr) { return Math.ceil(2.5 * sr / 80) + 128; }

class TuneProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate;
    this.on = false; this.key = 0; this.mask = new Array(12).fill(true);
    this.speed = 20; this.amount = 1; this.transpose = 0; this.report = false;
    this.N = 16384; this.M = this.N - 1;
    this.inBuf = new Float32Array(this.N);
    this.outBuf = new Float32Array(this.N);
    this.t = 0; // absolute sample index (input written up to t)
    this.D = tuneDelay(sr);
    this.Pmin = Math.floor(sr / 1000); this.Pmax = Math.floor(sr / 80);
    this.Pdef = Math.round(sr / 200);
    // decimated buffer for detection (by 2)
    this.decN = 4096; this.dec = new Float32Array(this.decN); this.decW = 0; this.decAcc = 0; this.decPhase = 0;
    this.W = 512; this.tauMax = Math.min(450, Math.floor(sr / 2 / 60)); this.tauMin = Math.max(2, Math.floor(sr / 2 / 1100));
    this.diff = new Float32Array(this.tauMax + 1);
    this.HOP = 512; this.sinceDet = 0;
    // history of analysis results, by hop index
    this.H = 64; this.hRatio = new Float32Array(this.H).fill(1); this.hP = new Float32Array(this.H).fill(this.Pdef); this.hK = new Int32Array(this.H).fill(-1);
    this.curLogRatio = 0; this.lastK = -1;
    this.sMark = 0; this.aMark = 0; this.started = false;
    this.repCount = 0; this.lastF0 = 0; this.lastTarget = 0;
    this.port.onmessage = e => this.set(e.data);
  }
  set(d) {
    if ('on' in d) { const was = this.on; this.on = !!d.on; if (this.on && !was) this.reset(); }
    if ('key' in d) this.key = d.key | 0;
    if ('scale' in d) { const s = SCALES[d.scale] || SCALES.chromatic; this.mask = new Array(12).fill(false); for (const n of s) this.mask[n] = true; }
    if ('speed' in d) this.speed = Math.max(0, +d.speed);
    if ('amount' in d) this.amount = Math.min(1, Math.max(0, +d.amount));
    if ('transpose' in d) this.transpose = +d.transpose || 0;
    if ('report' in d) this.report = !!d.report;
  }
  reset() { this.inBuf.fill(0); this.outBuf.fill(0); this.started = false; this.curLogRatio = 0; }
  nearestNote(midi) {
    const r = Math.round(midi);
    let best = r, bd = 99;
    for (let o = -6; o <= 6; o++) {
      const n = r + o;
      const pc = ((n - this.key) % 12 + 12) % 12;
      if (!this.mask[pc]) continue;
      const dd = Math.abs(n - midi);
      if (dd < bd) { bd = dd; best = n; }
    }
    return best;
  }
  detect() {
    // YIN on the decimated buffer
    const sr2 = sampleRate / 2, W = this.W, tmax = this.tauMax, d = this.diff, buf = this.dec, Mk = this.decN - 1;
    const start = this.decW - W - tmax;
    let energy = 0;
    for (let j = 0; j < W; j++) { const v = buf[(start + j) & Mk]; energy += v * v; }
    const rms = Math.sqrt(energy / W);
    if (rms < 0.003) return 0;
    d[0] = 1; let run = 0, found = -1;
    for (let tau = 1; tau <= tmax; tau++) {
      let s = 0;
      for (let j = 0; j < W; j++) { const a = buf[(start + j) & Mk] - buf[(start + j + tau) & Mk]; s += a * a; }
      run += s;
      d[tau] = run > 0 ? s * tau / run : 1;
    }
    for (let tau = this.tauMin; tau < tmax; tau++) {
      if (d[tau] < 0.15) { while (tau + 1 < tmax && d[tau + 1] < d[tau]) tau++; found = tau; break; }
    }
    if (found < 0) {
      let mi = this.tauMin; for (let tau = this.tauMin; tau < tmax; tau++) if (d[tau] < d[mi]) mi = tau;
      if (d[mi] < 0.3) found = mi; else return 0;
    }
    let tau = found;
    if (tau > 1 && tau < tmax) {
      const a = d[tau - 1], b = d[tau], c = d[tau + 1], den = a - 2 * b + c;
      if (den !== 0) tau = tau + 0.5 * (a - c) / den;
    }
    const f0 = sr2 / tau;
    return (f0 > 60 && f0 < 1100) ? f0 : 0;
  }
  analyse() {
    const sr = sampleRate;
    const f0 = this.detect();
    const tr = this.transpose;
    let targetLog, P;
    if (f0 > 0) {
      const midi = 69 + 12 * Math.log2(f0 / 440);
      const near = this.nearestNote(midi);
      const corr = (near - midi) * this.amount;
      targetLog = (corr + tr) / 12;
      P = Math.min(this.Pmax, Math.max(this.Pmin, sr / f0));
      this.lastF0 = f0; this.lastTarget = near;
    } else {
      targetLog = tr / 12; P = this.Pdef; this.lastF0 = 0;
    }
    // smoothing (time constant = speed ms), applied per hop
    const hopSec = this.HOP / sr;
    if (this.speed <= 0.5 || f0 === 0) this.curLogRatio = f0 === 0 ? this.curLogRatio + (targetLog - this.curLogRatio) * 0.5 : targetLog;
    else { const a = 1 - Math.exp(-hopSec * 1000 / this.speed); this.curLogRatio += (targetLog - this.curLogRatio) * a; }
    const k = Math.floor(this.t / this.HOP);
    const i = ((k % this.H) + this.H) % this.H;
    this.hK[i] = k; this.hRatio[i] = Math.pow(2, this.curLogRatio); this.hP[i] = P;
    this.lastK = k;
    if (this.report && ++this.repCount % 4 === 0) {
      this.port.postMessage({ f0: this.lastF0, target: this.lastTarget, ratio: Math.pow(2, this.curLogRatio) });
    }
  }
  lookup(c) {
    // analysis window centre is ~ (W + tauMax) decimated samples behind detection time
    const k = Math.floor((c + (this.W + this.tauMax)) / this.HOP);
    const kk = Math.min(k, this.lastK);
    const i = ((kk % this.H) + this.H) % this.H;
    if (this.hK[i] !== kk) return [Math.pow(2, this.transpose / 12), this.Pdef];
    return [this.hRatio[i], this.hP[i]];
  }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const n = out[0].length;
    const x = inp && inp[0] ? inp[0] : null;
    if (!this.on) {
      for (let ch = 0; ch < out.length; ch++) { if (x) out[ch].set(x); else out[ch].fill(0); }
      return true;
    }
    const M = this.M, inBuf = this.inBuf, outBuf = this.outBuf;
    // write input
    for (let j = 0; j < n; j++) {
      const v = x ? x[j] : 0;
      inBuf[(this.t + j) & M] = v;
      // decimate by 2
      this.decAcc += v; this.decPhase++;
      if (this.decPhase === 2) { this.dec[this.decW & (this.decN - 1)] = this.decAcc * 0.5; this.decW++; this.decAcc = 0; this.decPhase = 0; }
    }
    this.sinceDet += n;
    const tStart = this.t;
    this.t += n;
    if (this.sinceDet >= this.HOP) { this.sinceDet -= this.HOP; this.analyse(); }
    const tEnd = this.t;
    if (!this.started) { this.started = true; this.sMark = tStart; this.aMark = tStart - this.D; }
    // synthesis
    let guard = 0;
    while (guard++ < 64) {
      const s = this.sMark;
      const c = s - this.D;
      const [ratio, Pr] = this.lookup(c);
      const P = Math.round(Pr);
      if (s >= tEnd + P) break;
      while (this.aMark + P * 0.5 < c) this.aMark += P;
      if (this.aMark > c + 2 * P) this.aMark = c; // resync after jumps
      const a = Math.round(this.aMark), si = Math.round(s);
      const g = ratio > 1 ? 1 / ratio : 1;
      for (let k = -P + 1; k < P; k++) {
        const w = 0.5 * (1 + Math.cos(Math.PI * k / P)) * g;
        outBuf[(si + k) & M] += inBuf[(a + k) & M] * w;
      }
      this.sMark += Math.max(this.Pmin, P / ratio);
    }
    const o0 = out[0];
    for (let j = 0; j < n; j++) { const idx = (tStart + j) & M; o0[j] = outBuf[idx]; outBuf[idx] = 0; }
    for (let ch = 1; ch < out.length; ch++) out[ch].set(o0);
    return true;
  }
}
registerProcessor('vs-tune', TuneProcessor);

class DynProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.gateOn = false; this.gateThr = 0.01; this.gateFloor = 0.03;
    this.deOn = false; this.deThr = 0.05; this.deCoef = 0.5;
    this.env = 0; this.gGain = 1; this.hold = 0; this.lp = 0; this.deEnv = 0;
    this.setFreq(6000);
    this.port.onmessage = e => {
      const d = e.data;
      if ('gateOn' in d) this.gateOn = !!d.gateOn;
      if ('gateThr' in d) this.gateThr = Math.pow(10, d.gateThr / 20);
      if ('gateRange' in d) this.gateFloor = Math.pow(10, -Math.abs(d.gateRange) / 20);
      if ('deOn' in d) this.deOn = !!d.deOn;
      if ('deThr' in d) this.deThr = Math.pow(10, d.deThr / 20);
      if ('deFreq' in d) this.setFreq(d.deFreq);
    };
  }
  setFreq(f) { this.deCoef = 1 - Math.exp(-2 * Math.PI * f / sampleRate); }
  process(inputs, outputs) {
    const x = inputs[0] && inputs[0][0], out = outputs[0];
    const n = out[0].length, o = out[0];
    if (!x) { for (const ch of out) ch.fill(0); return true; }
    if (!this.gateOn && !this.deOn) { for (const ch of out) ch.set(x); return true; }
    const sr = sampleRate;
    const atk = Math.exp(-1 / (0.001 * sr)), rel = Math.exp(-1 / (0.12 * sr));
    const gAtk = Math.exp(-1 / (0.002 * sr)), gRel = Math.exp(-1 / (0.08 * sr));
    const holdS = 0.06 * sr;
    const dAtk = Math.exp(-1 / (0.0005 * sr)), dRel = Math.exp(-1 / (0.04 * sr));
    for (let j = 0; j < n; j++) {
      let v = x[j];
      if (this.deOn) {
        this.lp += (v - this.lp) * this.deCoef;
        const hi = v - this.lp, ah = Math.abs(hi);
        this.deEnv = ah > this.deEnv ? dAtk * this.deEnv + (1 - dAtk) * ah : dRel * this.deEnv + (1 - dRel) * ah;
        let g = 1;
        if (this.deEnv > this.deThr) g = Math.pow(this.deThr / this.deEnv, 0.75);
        v = this.lp + hi * g;
      }
      if (this.gateOn) {
        const a = Math.abs(v);
        this.env = a > this.env ? atk * this.env + (1 - atk) * a : rel * this.env + (1 - rel) * a;
        let target;
        if (this.env > this.gateThr) { target = 1; this.hold = holdS; }
        else if (this.hold > 0) { target = 1; this.hold--; }
        else target = this.gateFloor;
        this.gGain = target > this.gGain ? gAtk * this.gGain + (1 - gAtk) * target : gRel * this.gGain + (1 - gRel) * target;
        v *= this.gGain;
      }
      o[j] = v;
    }
    for (let ch = 1; ch < out.length; ch++) out[ch].set(o);
    return true;
  }
}
registerProcessor('vs-dyn', DynProcessor);

class RecProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.startF = -1; this.stopF = -1; this.recording = false;
    this.chunk = new Float32Array(8192); this.ci = 0;
    this.peak = 0; this.meterCount = 0;
    this.port.onmessage = e => {
      const d = e.data;
      if (d.cmd === 'start') { this.startF = d.frame; this.stopF = -1; this.recording = true; this.ci = 0; }
      if (d.cmd === 'stop') { this.stopF = d.frame; }
      if (d.cmd === 'cancel') { this.recording = false; this.ci = 0; }
    };
  }
  flush() {
    if (this.ci > 0) { const c = this.chunk.slice(0, this.ci); this.port.postMessage({ chunk: c }, [c.buffer]); this.ci = 0; }
  }
  process(inputs) {
    const x = inputs[0] && inputs[0][0];
    const n = 128;
    if (x) for (let j = 0; j < x.length; j++) { const a = Math.abs(x[j]); if (a > this.peak) this.peak = a; }
    if (++this.meterCount >= 12) { this.port.postMessage({ peak: this.peak }); this.peak = 0; this.meterCount = 0; }
    if (this.recording && x) {
      const f0 = currentFrame;
      for (let j = 0; j < x.length; j++) {
        const f = f0 + j;
        if (f < this.startF) continue;
        if (this.stopF >= 0 && f >= this.stopF) {
          this.flush(); this.recording = false; this.port.postMessage({ done: true }); break;
        }
        this.chunk[this.ci++] = x[j];
        if (this.ci === this.chunk.length) this.flush();
      }
    } else if (this.recording && !x && this.stopF >= 0 && currentFrame >= this.stopF) {
      this.flush(); this.recording = false; this.port.postMessage({ done: true });
    }
    return true;
  }
}
registerProcessor('vs-rec', RecProcessor);
