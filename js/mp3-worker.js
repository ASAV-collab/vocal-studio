// MP3 encoder running in a worker, using the bundled LAME port (vendor/lame.min.js, LGPL).
importScripts('../vendor/lame.min.js');

onmessage = e => {
  try {
    const { l, r, sr, kbps } = e.data;
    const enc = new lamejs.Mp3Encoder(2, sr, kbps);
    const toI16 = (src, from, n) => {
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, src[from + i])); out[i] = s < 0 ? s * 32768 : s * 32767; }
      return out;
    };
    const parts = [], block = 1152 * 20, len = l.length;
    for (let i = 0; i < len; i += block) {
      const n = Math.min(block, len - i);
      const b = enc.encodeBuffer(toI16(l, i, n), toI16(r, i, n));
      if (b.length) parts.push(new Uint8Array(b));
      if ((i / block) % 20 === 0) postMessage({ progress: i / len });
    }
    const f = enc.flush();
    if (f.length) parts.push(new Uint8Array(f));
    postMessage({ parts });
  } catch (err) {
    postMessage({ error: String(err && err.message || err) });
  }
};
