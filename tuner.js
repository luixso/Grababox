// Detector de altura YIN (de Cheveigné & Kawahara) con interpolación parabólica sobre la función de diferencia.
// Devuelve { f: frecuencia en Hz, conf: 0..1 } o null si no hay una nota clara.
(function (root) {
  let diff = new Float32Array(0), cmnd = new Float32Array(0);

  function detect(buf, sr, minF, maxF) {
    const tauMax = Math.min(Math.floor(sr / minF), Math.floor(buf.length / 2));
    const tauMin = Math.max(2, Math.floor(sr / maxF));
    const W = Math.min(2048, buf.length - tauMax);
    if (W < 256 || tauMax <= tauMin + 2) return null;
    if (diff.length < tauMax + 2) { diff = new Float32Array(tauMax + 2); cmnd = new Float32Array(tauMax + 2); }
    // la ventana se toma del final del búfer (lo más reciente)
    const off = buf.length - W - tauMax;

    // nivel de señal
    let e = 0;
    for (let i = 0; i < W; i++) { const v = buf[off + i]; e += v * v; }
    const rms = Math.sqrt(e / W);
    if (rms < 0.004) return { silent: true, rms };

    // 1) función de diferencia
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let s = 0;
      for (let i = 0; i < W; i++) { const d = buf[off + i] - buf[off + i + tau]; s += d * d; }
      diff[tau] = s;
    }
    // 2) diferencia normalizada por la media acumulada
    cmnd[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) { run += diff[tau]; cmnd[tau] = run > 0 ? diff[tau] * tau / run : 1; }
    // 3) primer mínimo por debajo del umbral
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (cmnd[t] < 0.12) { while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++; tau = t; break; }
    }
    if (tau < 0) {
      let best = tauMin;
      for (let t = tauMin; t <= tauMax; t++) if (cmnd[t] < cmnd[best]) best = t;
      if (cmnd[best] > 0.3) return { silent: false, rms, f: 0, conf: 0 };
      tau = best;
    }
    // 4) interpolación parabólica sobre la diferencia cruda
    let t = tau;
    if (t > 1 && t < tauMax) {
      const a = diff[t - 1], b = diff[t], c = diff[t + 1], den = a - 2 * b + c;
      if (den > 0) t = tau + 0.5 * (a - c) / den;
    }
    return { silent: false, rms, f: sr / t, conf: 1 - cmnd[tau] };
  }

  root.Pitch = { detect };
})(typeof window !== 'undefined' ? window : globalThis);
