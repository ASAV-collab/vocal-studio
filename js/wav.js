// WAV encoding (16-bit with dither, 24-bit, or 32-bit float) and MP3 via a worker.

export function encodeWav(channels, sr, bits = 24) {
  const nch = channels.length, len = channels[0].length;
  const float = bits === 32;
  const bps = bits / 8, block = nch * bps;
  const dataLen = len * block;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, float ? 3 : 1, true);
  v.setUint16(22, nch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * block, true);
  v.setUint16(32, block, true); v.setUint16(34, bits, true);
  str(36, 'data'); v.setUint32(40, dataLen, true);
  let o = 44;
  if (float) {
    for (let i = 0; i < len; i++) for (let c = 0; c < nch; c++) { v.setFloat32(o, channels[c][i], true); o += 4; }
  } else if (bits === 16) {
    for (let i = 0; i < len; i++) for (let c = 0; c < nch; c++) {
      const d = (Math.random() - Math.random()) / 32768; // TPDF dither
      let s = Math.max(-1, Math.min(1, channels[c][i] + d));
      v.setInt16(o, Math.round(s * 32767), true); o += 2;
    }
  } else {
    for (let i = 0; i < len; i++) for (let c = 0; c < nch; c++) {
      let s = Math.max(-1, Math.min(1, channels[c][i]));
      let x = Math.round(s * 8388607);
      if (x < 0) x += 16777216;
      v.setUint8(o, x & 255); v.setUint8(o + 1, (x >> 8) & 255); v.setUint8(o + 2, (x >> 16) & 255); o += 3;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export function encodeMp3(channels, sr, kbps = 320, onProgress) {
  return new Promise((res, rej) => {
    const w = new Worker(new URL('./mp3-worker.js', import.meta.url));
    w.onmessage = e => {
      const d = e.data;
      if (d.progress != null) onProgress?.(d.progress);
      if (d.parts) { w.terminate(); res(new Blob(d.parts, { type: 'audio/mpeg' })); }
      if (d.error) { w.terminate(); rej(new Error(d.error)); }
    };
    w.onerror = e => { w.terminate(); rej(new Error(e.message || 'MP3 encoder failed')); };
    const l = channels[0].slice(), r = (channels[1] || channels[0]).slice();
    w.postMessage({ l, r, sr, kbps }, [l.buffer, r.buffer]);
  });
}
