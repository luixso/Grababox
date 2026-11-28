'use strict';
{
// ───────────────────────── utilidades
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mod = (a, m) => ((a % m) + m) % m;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COLORS = ['#5ad1e6', '#f5c84c', '#c49bff', '#ff8a65', '#7bdcb5', '#ff6fa8'];
const KEYS = ['—', 'Do', 'Do m', 'Do#', 'Do# m', 'Re', 'Re m', 'Mib', 'Mib m', 'Mi', 'Mi m', 'Fa', 'Fa m', 'Fa#', 'Fa# m', 'Sol', 'Sol m', 'Lab', 'Lab m', 'La', 'La m', 'Sib', 'Sib m', 'Si', 'Si m'];
const SIGS = [[2, '2/4'], [3, '3/4'], [4, '4/4'], [5, '5/4'], [6, '6/8'], [7, '7/8']];
const SECTIONS = ['Intro', 'Estrofa', 'Pre', 'Estribillo', 'Puente', 'Solo', 'Final', 'Idea'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const fmtT = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60); const r = s - m * 60; return m + ':' + (r < 10 ? '0' : '') + r.toFixed(1); };
const fmtDur = (s) => { s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const fmtDate = (ts) => { const d = new Date(ts); return d.getDate() + ' ' + MESES[d.getMonth()] + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

// ───────────────────────── ajustes (por dispositivo)
const DEF = { quality: 'alta', latencyMs: null, sound: 'madera', accent: true, subdiv: 1, countIn: 1, metroPlay: false, metroRec: true, metroVol: 0.7, metroOn: true };
let st = { ...DEF };
try { Object.assign(st, JSON.parse(localStorage.getItem('maqueta.st') || '{}')); } catch (e) {}
const saveSt = () => { try { localStorage.setItem('maqueta.st', JSON.stringify(st)); } catch (e) {} };

// ───────────────────────── base de datos
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('maqueta', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('ideas', { keyPath: 'id' }); d.createObjectStore('audio'); };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  run(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  all() { return this.run('ideas', 'readonly', (s) => s.getAll()); },
  put(i) { return this.run('ideas', 'readwrite', (s) => { s.put(i); }); },
  del(id) { return this.run('ideas', 'readwrite', (s) => { s.delete(id); }); },
  getA(id) { return this.run('audio', 'readonly', (s) => s.get(id)); },
  putA(id, v) { return this.run('audio', 'readwrite', (s) => { s.put(v, id); }); },
  delA(id) { return this.run('audio', 'readwrite', (s) => { s.delete(id); }); },
};

// ───────────────────────── estado
let ideas = [];
let cur = null;           // idea abierta
const V = { pps: 40, pos: 0, sel: null, loop: false, loopR: null, filterTag: null, touching: false };
const bufs = new Map();   // id de pista -> AudioBuffer
const peaks = new Map();  // id de pista -> Float32Array (100 por segundo)
const PPS = 100;

const trackLen = (t) => t.trimEnd - t.trimStart;
const ideaDur = (i = cur) => i.tracks.reduce((m, t) => Math.max(m, t.offset + trackLen(t)), 0);
const beatDur = () => 60 / cur.bpm;   // en 6/8 y 7/8 el BPM cuenta corcheas
const barDur = () => beatDur() * cur.sig;
const anySolo = () => cur.tracks.some((t) => t.solo);
const audible = (t) => !t.mute && (!anySolo() || t.solo);

// ───────────────────────── motor de audio
const A = {
  ctx: null, master: null, metroOut: null, gains: new Map(),
  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
      this.metroOut = this.ctx.createGain(); this.metroOut.connect(this.ctx.destination);
      this.noise = this.ctx.createBuffer(1, 2048, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  gainFor(t) {
    let g = this.gains.get(t.id);
    if (!g) { g = this.ctx.createGain(); g.connect(this.master); this.gains.set(t.id, g); }
    return g;
  },
  syncGains() {
    if (!this.ctx || !cur) return;
    for (const t of cur.tracks) this.gainFor(t).gain.setTargetAtTime(audible(t) ? t.gain : 0, this.ctx.currentTime, 0.015);
  },
  click(time, level) {   // level: 2 acento, 1 pulso, 0 subdivisión
    const c = this.ctx, g = c.createGain(), vol = st.metroVol * [0.35, 0.75, 1][level];
    g.connect(this.metroOut);
    if (st.sound === 'click') {
      const s = c.createBufferSource(); s.buffer = this.noise;
      const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = level === 2 ? 2500 : 1500;
      s.connect(f); f.connect(g); g.gain.value = vol * 1.6; s.start(time);
    } else {
      const o = c.createOscillator();
      o.type = st.sound === 'bip' ? 'square' : 'triangle';
      o.frequency.value = st.sound === 'bip' ? [880, 1000, 1500][level] : [1300, 1600, 2400][level];
      o.connect(g);
      const len = st.sound === 'bip' ? 0.06 : 0.035;
      g.gain.setValueAtTime(vol * (st.sound === 'bip' ? 0.35 : 1), time);
      g.gain.exponentialRampToValueAtTime(0.0001, time + len);
      o.start(time); o.stop(time + len + 0.01);
    }
  },
};

async function loadTrack(t) {
  if (bufs.has(t.id)) return bufs.get(t.id);
  const rec = await DB.getA(t.id);
  if (!rec) return null;
  const pcm = new Int16Array(rec.pcm);
  const b = new AudioBuffer({ length: Math.max(1, pcm.length), numberOfChannels: 1, sampleRate: rec.sr });
  const f = b.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
  bufs.set(t.id, b);
  peaks.set(t.id, calcPeaks(f, rec.sr));
  return b;
}
function calcPeaks(f, sr) {
  const blk = sr / PPS, n = Math.ceil(f.length / blk), p = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let m = 0; const a = Math.floor(k * blk), b = Math.min(f.length, Math.floor((k + 1) * blk));
    for (let i = a; i < b; i++) { const v = f[i] < 0 ? -f[i] : f[i]; if (v > m) m = v; }
    p[k] = m;
  }
  return p;
}

// ───────────────────────── transporte
const T = { playing: false, segs: [], srcs: [], timer: 0, metroUpTo: 0, loop: null, rec: false, wake: null };

function metroActive() { return st.metroOn && (T.rec ? st.metroRec : st.metroPlay); }

function scheduleSeg(seg) {
  if (seg.pre) return;
  const c = A.ctx;
  for (const t of cur.tracks) {
    const b = bufs.get(t.id); if (!b) continue;
    const a = t.offset, e = t.offset + trackLen(t);
    const x = Math.max(a, seg.t0), y = Math.min(e, seg.t1);
    if (y - x < 0.005) continue;
    const s = c.createBufferSource(); s.buffer = b;
    s.connect(A.gainFor(t));
    s.start(seg.c0 + (x - seg.t0), t.trimStart + (x - a), y - x);
    T.srcs.push(s);
  }
}

function startPlay(from, { countIn = 0, rec = false } = {}) {
  const c = A.ensure();
  stopSources();
  A.syncGains();
  T.rec = rec;
  T.loop = (!rec && V.loop && V.loopR) ? V.loopR.slice() : null;
  if (T.loop && (from < T.loop[0] || from >= T.loop[1] - 0.05)) from = T.loop[0];
  const c0 = c.currentTime + 0.12 + countIn;
  T.c0 = c0; T.from = from; T.segs = [];
  if (countIn > 0) T.segs.push({ t0: from - countIn, t1: from, c0: c0 - countIn, pre: true });
  const first = { t0: from, t1: T.loop ? T.loop[1] : Infinity, c0 };
  T.segs.push(first); scheduleSeg(first);
  T.metroUpTo = c.currentTime;
  T.playing = true;
  tick();
  T.timer = setInterval(tick, 25);
  wake(true);
  uiTransport();
}

function tick() {
  const c = A.ctx, now = c.currentTime, ahead = now + 0.2;
  if (T.loop) {
    let last = T.segs[T.segs.length - 1];
    while (last.c0 + (last.t1 - last.t0) < now + 1.0) {
      const s = { t0: T.loop[0], t1: T.loop[1], c0: last.c0 + (last.t1 - last.t0) };
      T.segs.push(s); scheduleSeg(s); last = s;
    }
  }
  const sounding = metroActive() || T.segs.some((s) => s.pre);
  if (sounding) {
    const step = beatDur() / (st.subdiv || 1), sub = st.subdiv || 1;
    for (const s of T.segs) {
      if (s.pre === undefined && !metroActive()) continue;
      const cEnd = s.c0 + (s.t1 - s.t0);
      const ca = Math.max(T.metroUpTo, s.c0), cb = Math.min(ahead, cEnd);
      if (cb <= ca) continue;
      const ta = s.t0 + (ca - s.c0), tb = s.t0 + (cb - s.c0);
      for (let n = Math.ceil(ta / step - 1e-6); n * step < tb - 1e-9; n++) {
        const time = s.c0 + (n * step - s.t0);
        if (time < now) continue;
        const k = mod(n, sub * cur.sig);
        const lvl = k % sub ? 0 : (k === 0 && st.accent ? 2 : 1);
        A.click(time, lvl);
      }
    }
  }
  T.metroUpTo = ahead;
  // fin automático
  if (!T.rec && !T.loop && !metroActive()) {
    const d = ideaDur();
    if (posNow() > d + 0.3) { stopPlay(); V.pos = d > 0 ? 0 : V.pos; draw(); }
  }
  T.segs = T.segs.filter((s, i) => i >= T.segs.length - 3 || s.c0 + (s.t1 - s.t0) > now - 1);
}

function posNow() {
  if (!T.playing) return V.pos;
  const now = A.ctx.currentTime;
  let seg = T.segs[0];
  for (const s of T.segs) if (s.c0 <= now) seg = s;
  return seg.t0 + (now - seg.c0);
}
function stopSources() {
  for (const s of T.srcs) { try { s.stop(); } catch (e) {} }
  T.srcs = [];
}
function stopPlay() {
  if (!T.playing) return;
  const p = posNow();
  stopSources();
  clearInterval(T.timer);
  T.playing = false; T.rec = false;
  V.pos = Math.max(0, p);
  wake(false);
  uiTransport();
}
async function wake(on) {
  try {
    if (on && !T.wake && navigator.wakeLock) T.wake = await navigator.wakeLock.request('screen');
    if (!on && T.wake) { T.wake.release(); T.wake = null; }
  } catch (e) {}
}

// ───────────────────────── grabación
const R = { stream: null, node: null, src: null, loaded: false, on: false, chunks: [], T0: 0, from: 0, live: [], endWait: null, level: 0 };

async function ensureMic() {
  const c = A.ensure();
  if (R.stream && R.stream.active && R.node) return;
  R.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  if (!R.loaded) { await c.audioWorklet.addModule('rec-worklet.js'); R.loaded = true; }
  R.src = c.createMediaStreamSource(R.stream);
  R.node = new AudioWorkletNode(c, 'rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const z = c.createGain(); z.gain.value = 0;
  R.src.connect(R.node); R.node.connect(z); z.connect(c.destination);
  R.node.port.onmessage = (e) => onRecMsg(e.data);
}
function releaseMic() {
  if (R.on) return;
  try { R.src && R.src.disconnect(); R.node && R.node.disconnect(); } catch (e) {}
  if (R.stream) R.stream.getTracks().forEach((t) => t.stop());
  R.stream = R.node = R.src = null;
  setMeter(0);
}
function onRecMsg(m) {
  if (m.p !== undefined) setMeter(m.p);
  if (m.d) {
    R.chunks.push(m);
    const sr = A.ctx.sampleRate, blk = sr / PPS;
    // picos en vivo desde T0
    let start = Math.round((m.t - R.T0) * sr);
    for (let k = Math.max(0, Math.floor(start / blk)); (k * blk) < start + m.d.length; k++) {
      const a = Math.max(0, Math.floor(k * blk) - start), b = Math.min(m.d.length, Math.floor((k + 1) * blk) - start);
      let pk = R.live[k] || 0;
      for (let i = a; i < b; i++) { const v = Math.abs(m.d[i]); if (v > pk) pk = v; }
      if (b > a) R.live[k] = pk;
    }
  }
  if (m.end && R.endWait) { R.endWait(); R.endWait = null; }
}
function setMeter(p) {
  R.level = Math.max(p, R.level * 0.85);
  $('#meter').style.width = Math.min(100, Math.sqrt(R.level) * 100) + '%';
}

async function startRec() {
  if (R.on || R.busy) return;
  R.busy = true;
  try { await ensureMic(); }
  catch (e) { R.busy = false; toast('No se pudo usar el micrófono. Revisá el permiso del navegador.'); return; }
  if (T.playing) stopPlay();
  const from = V.pos;
  const ci = st.metroOn ? (st.countIn || 0) * barDur() : 0;
  R.chunks = []; R.live = []; R.from = from;
  startPlay(from, { countIn: ci, rec: true });
  R.T0 = T.c0;
  R.node.port.postMessage({ on: true });
  R.on = true; R.busy = false;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  uiTransport();
}

async function stopRec() {
  if (!R.on) return;
  R.on = false;
  const done = new Promise((r) => { R.endWait = r; setTimeout(r, 600); });
  R.node.port.postMessage({ on: false });
  await done;
  stopPlay();
  const sr = A.ctx.sampleRate;
  let total = 0;
  for (const ch of R.chunks) total = Math.max(total, Math.round((ch.t - R.T0) * sr) + ch.d.length);
  if (total < sr * 0.3) { R.live = []; V.pos = R.from; toast('Toma demasiado corta'); draw(); uiTransport(); return; }
  let f = new Float32Array(total);
  for (const ch of R.chunks) {
    const s = Math.round((ch.t - R.T0) * sr);
    for (let i = 0; i < ch.d.length; i++) { const j = s + i; if (j >= 0) f[j] = ch.d[i]; }
  }
  R.chunks = [];
  let rate = sr;
  if (st.quality === 'estandar') {
    const h = new Float32Array(Math.floor(f.length / 2));
    for (let i = 0; i < h.length; i++) h[i] = (f[2 * i] + f[2 * i + 1]) * 0.5;
    f = h; rate = sr / 2;
  }
  const pcm = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) pcm[i] = clamp(Math.round(f[i] * 32767), -32768, 32767);
  const lat = latencySec();
  const dur = f.length / rate;
  const n = cur.tracks.length;
  const t = {
    id: uid(), name: 'Toma ' + (cur.takeN = (cur.takeN || 0) + 1), color: COLORS[n % COLORS.length],
    offset: Math.max(0, R.from - lat), trimStart: Math.max(0, lat - R.from), trimEnd: dur, dur,
    gain: 1, mute: false, solo: false, sr: rate,
  };
  if (t.trimEnd - t.trimStart < 0.1) { toast('Toma demasiado corta'); return; }
  await DB.putA(t.id, { pcm: pcm.buffer, sr: rate });
  const b = new AudioBuffer({ length: f.length, numberOfChannels: 1, sampleRate: rate });
  b.getChannelData(0).set(f);
  bufs.set(t.id, b); peaks.set(t.id, calcPeaks(f, rate));
  cur.tracks.push(t);
  V.sel = t.id;
  R.live = [];
  V.pos = R.from;
  await saveIdea();
  layout(); draw(); uiTransport();
}

function latencySec() {
  if (st.latencyMs != null) return st.latencyMs / 1000;
  const c = A.ctx;
  return (c ? (c.outputLatency || 0) + (c.baseLatency || 0) : 0.02) + 0.01;
}

// ───────────────────────── ideas
function newIdea() {
  const now = Date.now();
  return { id: uid(), title: 'Idea ' + fmtDate(now), created: now, updated: now, bpm: 90, sig: 4, key: '—', tags: [], lyrics: '', chords: '', notes: '', markers: [], tracks: [], takeN: 0, wave: [], dur: 0 };
}
async function saveIdea(i = cur) {
  i.updated = Date.now();
  i.dur = ideaDur(i);
  i.wave = overview(i);
  await DB.put(i);
  const k = ideas.findIndex((x) => x.id === i.id);
  if (k < 0) ideas.push(i); else ideas[k] = i;
}
function overview(i) {
  const N = 40, d = i.dur || ideaDur(i), w = new Array(N).fill(0);
  if (!d) return w;
  for (const t of i.tracks) {
    const p = peaks.get(t.id); if (!p) continue;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * d, b = ((k + 1) / N) * d;
      const x = Math.max(a, t.offset), y = Math.min(b, t.offset + trackLen(t));
      if (y <= x) continue;
      for (let j = Math.floor((t.trimStart + x - t.offset) * PPS); j < (t.trimStart + y - t.offset) * PPS && j < p.length; j++) w[k] = Math.max(w[k], p[j]);
    }
  }
  return w.map((v) => Math.round(Math.min(1, Math.sqrt(v)) * 100) / 100);
}
let saveTimer = 0;
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => cur && saveIdea(), 500); };

// ───────────────────────── biblioteca
function renderLib() {
  const q = $('#q').value.trim().toLowerCase();
  const tags = [...new Set(ideas.flatMap((i) => i.tags))].sort();
  if (V.filterTag && !tags.includes(V.filterTag)) V.filterTag = null;
  $('#tagChips').innerHTML = tags.map((t) => `<button class="chip${t === V.filterTag ? ' on' : ''}" data-tag="${esc(t)}">${esc(t)}</button>`).join('');
  $('#tagChips').hidden = !tags.length;
  const list = ideas.slice().sort((a, b) => b.updated - a.updated).filter((i) => {
    if (V.filterTag && !i.tags.includes(V.filterTag)) return false;
    if (!q) return true;
    return [i.title, i.lyrics, i.chords, i.notes, i.key, i.tags.join(' ')].join(' ').toLowerCase().includes(q);
  });
  $('#libEmpty').hidden = ideas.length > 0;
  $('#list').innerHTML = list.map((i) => {
    const meta = [fmtDate(i.updated), fmtDur(i.dur || 0), i.tracks.length + (i.tracks.length === 1 ? ' pista' : ' pistas'), i.bpm + ' BPM', i.key !== '—' ? i.key : ''].filter(Boolean).join(' · ');
    const w = (i.wave || []).map((v, k) => `<rect x="${k * 2.1}" y="${18 - Math.max(1, v * 17)}" width="1.4" height="${Math.max(2, v * 34)}" rx=".7"/>`).join('');
    return `<li class="card" data-id="${esc(i.id)}"><h3>${esc(i.title)}</h3><svg class="w" viewBox="0 0 84 36" fill="${COLORS[0]}" opacity=".85">${w}</svg><div class="meta">${esc(meta)}</div>${i.tags.length ? `<div class="tags">${i.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</li>`;
  }).join('') || (ideas.length ? '<li class="empty" style="padding:40px 0">Nada coincide con la búsqueda.</li>' : '');
}

async function openIdea(i, { push = true } = {}) {
  cur = i;
  V.sel = null; V.pos = 0; V.loop = false; V.loopR = null;
  if (push) history.pushState({ v: 'idea' }, '');
  $('#lib').hidden = true; $('#idea').hidden = false;
  $('#ideaTitle').value = i.title;
  setTab('pistas');
  fillNotes();
  layout(); draw(); uiTransport();
  await Promise.all(i.tracks.map((t) => loadTrack(t).catch(() => null)));
  if (cur === i) { draw(); }
}
async function leaveIdea() {
  if (R.on) await stopRec();
  stopPlay();
  releaseMic();
  if (cur) await saveIdea();
  for (const g of A.gains.values()) g.disconnect();
  A.gains.clear();
  cur = null;
  $('#idea').hidden = true; $('#lib').hidden = false;
  renderLib();
}

// ───────────────────────── línea de tiempo (canvas)
const tl = $('#tl'), cv = $('#cv'), g2 = cv.getContext('2d');
const RULER = 34, LANE = 84, HEAD = 24;
let W = 0, H = 0, dpr = 1;

function totalDur() {
  let d = ideaDur();
  if (R.on) d = Math.max(d, posNow());
  for (const m of cur.markers) d = Math.max(d, m.t);
  return d + Math.max(20, 600 / V.pps * 4);
}
function layout() {
  if (!cur) return;
  const r = tl.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  W = Math.round(r.width); H = Math.round(r.height);
  if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px'; }
  const lanes = cur.tracks.length + (R.on ? 1 : 0);
  $('#space').style.width = Math.max(W, totalDur() * V.pps) + 'px';
  $('#space').style.height = Math.max(H, RULER + lanes * LANE + 70) + 'px';
}
function laneY(i) { return RULER + i * LANE - tl.scrollTop; }

function draw() {
  if (!cur || !W) return;
  const sx = tl.scrollLeft, pps = V.pps, c = g2;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, W, H);
  const t0 = sx / pps, t1 = (sx + W) / pps;
  const bd = barDur(), bt = beatDur();
  // secciones (fondo)
  const ms = cur.markers.slice().sort((a, b) => a.t - b.t);
  ms.forEach((m, k) => {
    const x0 = m.t * pps - sx, x1 = (k + 1 < ms.length ? ms[k + 1].t : totalDur()) * pps - sx;
    c.fillStyle = m.color + '10'; c.fillRect(x0, RULER, x1 - x0, H);
  });
  // rejilla
  const barPx = bd * pps;
  for (let b = Math.floor(t0 / bd); b * bd <= t1; b++) {
    const x = Math.round(b * bd * pps - sx) + 0.5;
    c.fillStyle = '#2a2d32'; c.fillRect(x, RULER, 1, H);
    if (bt * pps > 14) { c.fillStyle = '#1c1e21'; for (let k = 1; k < cur.sig; k++) c.fillRect(Math.round(x + k * bt * pps), RULER, 1, H); }
  }
  // loop
  if (V.loop && V.loopR) {
    const x0 = V.loopR[0] * pps - sx, x1 = V.loopR[1] * pps - sx;
    c.fillStyle = '#6ea8ff14'; c.fillRect(x0, RULER, x1 - x0, H);
  }
  // pistas
  cur.tracks.forEach((t, i) => drawLane(t, i, sx, pps));
  if (R.on) drawRecLane(cur.tracks.length, sx, pps);
  if (!cur.tracks.length && !R.on) {
    c.fillStyle = '#8f949b'; c.font = '15px system-ui,sans-serif'; c.textAlign = 'center';
    c.fillText('Tocá el botón rojo para grabar la primera toma', W / 2, RULER + 70);
    c.fillText('Cada toma nueva se suma como una capa', W / 2, RULER + 94);
    c.textAlign = 'left';
  }
  // regla
  c.fillStyle = '#1d1f22'; c.fillRect(0, 0, W, RULER);
  c.fillStyle = '#30343a'; c.fillRect(0, RULER - 1, W, 1);
  let step = 1; while (barPx * step < 38) step *= 2;
  c.font = '12px system-ui,sans-serif'; c.fillStyle = '#8f949b';
  for (let b = Math.floor(t0 / bd / step) * step; b * bd <= t1; b += step) {
    const x = b * bd * pps - sx;
    c.fillRect(Math.round(x), RULER - 10, 1, 9);
    c.fillText(String(b + 1), x + 4, RULER - 4);
  }
  // marcadores
  ms.forEach((m) => {
    const x = m.t * pps - sx;
    if (x < -160 || x > W + 4) return;
    c.font = '600 12px system-ui,sans-serif';
    const tw = c.measureText(m.label).width + 14;
    c.fillStyle = m.color; c.fillRect(Math.round(x), 2, 2, RULER - 2);
    roundRect(c, x, 3, tw, 17, 5); c.fill();
    c.fillStyle = '#141517'; c.fillText(m.label, x + 7, 15.5);
    m._hit = [x - 8, x + tw + 4];
  });
  if (V.loop && V.loopR) { c.fillStyle = '#6ea8ff'; c.fillRect(V.loopR[0] * pps - sx, RULER - 4, (V.loopR[1] - V.loopR[0]) * pps, 4); }
  // cabezal
  const px = Math.round(posNow() * pps - sx);
  c.fillStyle = R.on ? '#ff453a' : '#ecebe6';
  c.fillRect(px - 1, 0, 2, H);
  c.beginPath(); c.moveTo(px - 7, 0); c.lineTo(px + 7, 0); c.lineTo(px, 9); c.fill();
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

function drawLane(t, i, sx, pps) {
  const c = g2, y = laneY(i);
  if (y > H || y + LANE < RULER) return;
  const on = audible(t), sel = V.sel === t.id;
  c.fillStyle = sel ? '#1b1d21' : '#131416'; c.fillRect(0, y, W, LANE - 2);
  const x0 = t.offset * pps - sx, w = trackLen(t) * pps;
  const col = t.color;
  c.globalAlpha = on ? 1 : 0.35;
  c.fillStyle = col + (sel ? '40' : '26');
  roundRect(c, x0, y + HEAD, w, LANE - HEAD - 6, 6); c.fill();
  if (sel) { c.strokeStyle = col; c.lineWidth = 1.5; c.stroke(); }
  const p = peaks.get(t.id);
  if (p) {
    const mid = y + HEAD + (LANE - HEAD - 6) / 2, amp = (LANE - HEAD - 12) / 2;
    c.fillStyle = col;
    const a = Math.max(0, Math.floor(x0)), b = Math.min(W, Math.ceil(x0 + w));
    for (let x = a; x < b; x++) {
      const ts = t.trimStart + (x - x0) / pps, te = ts + 1 / pps;
      let m = 0;
      for (let j = Math.floor(ts * PPS), je = Math.max(j + 1, Math.ceil(te * PPS)); j < je && j < p.length; j++) if (p[j] > m) m = p[j];
      const h = Math.max(1, Math.sqrt(m) * amp);
      c.fillRect(x, mid - h, 1, h * 2);
    }
  }
  c.globalAlpha = 1;
  // cabecera pegajosa
  c.font = '600 13px system-ui,sans-serif'; c.fillStyle = on ? '#ecebe6' : '#8f949b';
  c.fillStyle = col; c.beginPath(); c.arc(14, y + 12, 4, 0, 7); c.fill();
  c.fillStyle = on ? '#ecebe6' : '#8f949b';
  c.fillText(t.name + (t.gain !== 1 ? '  ' + Math.round(t.gain * 100) + '%' : ''), 24, y + 16.5);
  chip(c, W - 82, y + 3, 'M', t.mute, '#f5c84c');
  chip(c, W - 42, y + 3, 'S', t.solo, '#6ea8ff');
}
function chip(c, x, y, txt, on, col) {
  c.fillStyle = on ? col : '#26292d'; roundRect(c, x, y, 34, 19, 5); c.fill();
  c.fillStyle = on ? '#141517' : '#8f949b'; c.font = '700 12px system-ui,sans-serif'; c.fillText(txt, x + 12, y + 14);
}
function drawRecLane(i, sx, pps) {
  const c = g2, y = laneY(i);
  c.fillStyle = '#1f1314'; c.fillRect(0, y, W, LANE - 2);
  c.fillStyle = '#ff453a'; c.font = '600 13px system-ui,sans-serif';
  c.beginPath(); c.arc(14, y + 12, 4, 0, 7); c.fill();
  c.fillText(posNow() < R.from ? 'Cuenta…' : 'Grabando', 24, y + 16.5);
  const mid = y + HEAD + (LANE - HEAD - 6) / 2, amp = (LANE - HEAD - 12) / 2;
  const x0 = R.from * pps - sx;
  for (let x = Math.max(0, Math.floor(x0)); x < W; x++) {
    const ts = (x - x0) / pps; let m = 0;
    for (let j = Math.floor(ts * PPS), je = Math.max(j + 1, Math.ceil((ts + 1 / pps) * PPS)); j < je; j++) if (R.live[j] > m) m = R.live[j];
    if (Math.floor(ts * PPS) >= R.live.length) break;
    const h = Math.max(1, Math.sqrt(m) * amp);
    c.fillRect(x, mid - h, 1, h * 2);
  }
}

// bucle de animación
let lastLayoutW = 0;
function frame() {
  if (cur && !$('#idea').hidden) {
    if (T.playing || R.on) {
      const p = posNow(), px = p * V.pps, sx = tl.scrollLeft;
      if (!V.touching && p >= 0 && (px > sx + W - 40 || px < sx)) tl.scrollLeft = Math.max(0, px - W * 0.2);
      if (R.on && (px > parseFloat($('#space').style.width) - W)) layout();
      draw(); readout(p);
    } else if (R.level > 0.002) { setMeter(0); }
  }
  requestAnimationFrame(frame);
}
function readout(p = posNow()) {
  if (!cur) return;
  $('#tTime').textContent = (p < 0 ? '-' : '') + fmtT(Math.abs(p));
  if (p < 0) { $('#tBar').textContent = 'cuenta'; return; }
  const bd = barDur(), b = Math.floor(p / bd + 1e-6);
  $('#tBar').textContent = 'compás ' + (b + 1) + '.' + (Math.floor((p - b * bd) / beatDur() + 1e-6) + 1);
}

// gestos: toque, pellizco, rueda
let pd = null, pinch = null;
tl.addEventListener('pointerdown', (e) => { pd = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId }; V.touching = true; });
tl.addEventListener('pointermove', (e) => { if (pd && pd.id === e.pointerId && Math.hypot(e.clientX - pd.x, e.clientY - pd.y) > 10) pd.moved = true; });
const endPtr = (e) => {
  V.touching = false;
  if (pd && pd.id === e.pointerId && !pd.moved && !pinch && Date.now() - pd.t < 600 && e.type === 'pointerup') onTap(e.clientX, e.clientY);
  pd = null;
};
tl.addEventListener('pointerup', endPtr); tl.addEventListener('pointercancel', endPtr);
tl.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    const [a, b] = e.touches;
    const r = tl.getBoundingClientRect(), cx = (a.clientX + b.clientX) / 2 - r.left;
    pinch = { d: Math.abs(a.clientX - b.clientX) + 1, pps: V.pps, t: (tl.scrollLeft + cx) / V.pps, cx };
  }
}, { passive: true });
tl.addEventListener('touchmove', (e) => {
  if (pinch && e.touches.length === 2) {
    e.preventDefault();
    const [a, b] = e.touches;
    setZoom(pinch.pps * (Math.abs(a.clientX - b.clientX) + 1) / pinch.d, pinch.t, pinch.cx);
  }
}, { passive: false });
tl.addEventListener('touchend', (e) => { if (e.touches.length < 2) setTimeout(() => { pinch = null; }, 50); });
tl.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  const r = tl.getBoundingClientRect(), cx = e.clientX - r.left;
  setZoom(V.pps * (e.deltaY < 0 ? 1.15 : 0.87), (tl.scrollLeft + cx) / V.pps, cx);
}, { passive: false });
tl.addEventListener('scroll', () => { if (!T.playing) draw(); }, { passive: true });

function setZoom(pps, anchorT, anchorX) {
  if (anchorT === undefined) { anchorT = posNow(); anchorX = clamp(anchorT * V.pps - tl.scrollLeft, 0, W); }
  V.pps = clamp(pps, 4, 400);
  layout();
  tl.scrollLeft = Math.max(0, anchorT * V.pps - anchorX);
  draw();
}

function onTap(cx, cy) {
  const r = tl.getBoundingClientRect(), x = cx - r.left, y = cy - r.top;
  const t = Math.max(0, (x + tl.scrollLeft) / V.pps);
  if (y < RULER) {
    const m = cur.markers.find((m) => m._hit && x >= m._hit[0] && x <= m._hit[1]);
    if (m) return markerSheet(m);
    return seek(t);
  }
  const i = Math.floor((y + tl.scrollTop - RULER) / LANE);
  const tr = cur.tracks[i];
  if (tr && !R.on) {
    const ly = y + tl.scrollTop - RULER - i * LANE;
    if (ly < HEAD + 4) {
      if (x > W - 46) { tr.solo = !tr.solo; A.syncGains(); saveSoon(); return draw(); }
      if (x > W - 88) { tr.mute = !tr.mute; A.syncGains(); saveSoon(); return draw(); }
      V.sel = tr.id; draw(); return trackSheet(tr);
    }
    V.sel = tr.id;
  } else if (!R.on) V.sel = null;
  seek(t);
}
function seek(t) {
  if (R.on) return;
  if (T.playing) { startPlay(t); } else V.pos = t;
  draw(); readout(t);
}

// ───────────────────────── transporte UI
function uiTransport() {
  if (!cur) return;
  const pl = $('#tPlay');
  pl.innerHTML = `<svg class="i f"><use href="#i-${T.playing && !R.on ? 'pause' : 'play'}"/></svg>`;
  pl.setAttribute('aria-label', T.playing ? 'Pausa' : 'Reproducir');
  const rb = $('#tRec');
  rb.innerHTML = `<svg class="i f"><use href="#i-${R.on ? 'stop' : 'rec'}"/></svg>`;
  rb.classList.toggle('live', R.on);
  rb.setAttribute('aria-label', R.on ? 'Detener grabación' : 'Grabar');
  $('#tLoop').classList.toggle('on', V.loop);
  $('#tMetro').classList.toggle('off', !st.metroOn);
  $('#tBpm').textContent = cur.bpm;
  renderSecChips();
  readout();
  draw();
}
function renderSecChips() {
  const ms = cur.markers.slice().sort((a, b) => a.t - b.t);
  $('#secChips').innerHTML = (ms.length ? '' : '<span style="color:var(--mut);font-size:14px;padding-left:2px">Marcá secciones con la bandera</span>') + ms.map((m) => `<button class="chip" data-m="${esc(m.id)}"><i style="background:${m.color}"></i>${esc(m.label)}</button>`).join('');
  requestAnimationFrame(() => { layout(); draw(); });
}
function sectionAt(p) {
  const ms = cur.markers.slice().sort((a, b) => a.t - b.t);
  let k = -1; ms.forEach((m, i) => { if (m.t <= p + 1e-3) k = i; });
  if (k < 0) return null;
  return { m: ms[k], a: ms[k].t, b: k + 1 < ms.length ? ms[k + 1].t : Math.max(ideaDur(), ms[k].t + 0.5) };
}

$('#tPlay').onclick = () => {
  A.ensure();
  if (R.on) return stopRec();
  if (T.playing) stopPlay(); else startPlay(V.pos);
};
$('#tRec').onclick = () => { A.ensure(); R.on ? stopRec() : startRec(); };
$('#tHome').onclick = () => {
  if (R.on) return;
  const p = posNow();
  const prev = cur.markers.map((m) => m.t).filter((t) => t < p - 0.5).sort((a, b) => b - a)[0];
  const to = prev !== undefined && p > 0 ? prev : 0;
  if (T.playing) startPlay(to); else V.pos = to;
  tl.scrollLeft = Math.max(0, to * V.pps - 20);
  draw(); readout();
};
$('#tMark').onclick = () => {
  const t = posNow();
  const used = cur.markers.map((m) => m.label);
  const label = SECTIONS.find((s) => !used.includes(s)) || 'Marca';
  const m = { id: uid(), t: Math.max(0, t), label, color: COLORS[cur.markers.length % COLORS.length] };
  cur.markers.push(m); saveSoon(); uiTransport();
  toast(`Marcador “${label}” en ${fmtT(t)}`, 'Editar', () => markerSheet(m));
};
$('#tLoop').onclick = () => {
  if (V.loop) { V.loop = false; toast('Repetición desactivada'); }
  else {
    const s = sectionAt(posNow());
    const d = ideaDur();
    if (!s && d < 0.5) return toast('Grabá algo primero');
    V.loopR = s ? [s.a, s.b] : [0, d];
    V.loop = true;
    toast('Repetir: ' + (s ? s.m.label : 'toda la idea'));
  }
  if (T.playing && !R.on) startPlay(posNow());
  uiTransport();
};
$('#tMetro').onclick = () => metroSheet();
$('#zIn').onclick = () => setZoom(V.pps * 1.5);
$('#zOut').onclick = () => setZoom(V.pps / 1.5);
$('#secChips').onclick = (e) => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  const m = cur.markers.find((x) => x.id === b.dataset.m); if (!m) return;
  if (V.loop) { const s = sectionAt(m.t); V.loopR = [s.a, s.b]; }
  seek(m.t);
  tl.scrollLeft = Math.max(0, m.t * V.pps - 20);
  draw();
};

// ───────────────────────── hojas (diálogos)
let sheetOpen = false;
function sheet(html, mount) {
  $('#sheetCard').innerHTML = html;
  $('#toast').hidden = true;
  if (!sheetOpen) { history.pushState({ v: 'sheet' }, ''); sheetOpen = true; }
  $('#sheet').hidden = false;
  mount && mount($('#sheetCard'));
}
function closeSheet() { if (sheetOpen) history.back(); }
function hideSheet() { sheetOpen = false; $('#sheet').hidden = true; $('#sheetCard').innerHTML = ''; }
$('#sheetBg').onclick = closeSheet;
window.addEventListener('popstate', () => {
  if (sheetOpen) { hideSheet(); return; }
  if (cur) leaving = leaveIdea();
});
let leaving = null;
const tog = (id, on, label) => `<button class="tog${on ? ' on' : ''}" id="${id}" role="switch" aria-checked="${on}"><span>${label}</span><i></i></button>`;
const segB = (name, opts, val) => `<div class="seg" data-seg="${name}">${opts.map(([v, l]) => `<button data-v="${esc(v)}" class="${String(v) === String(val) ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
function bindSeg(root, name, fn) {
  const el = root.querySelector(`[data-seg="${name}"]`);
  el.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; el.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset.v); };
}
function bindTog(root, id, fn) {
  const el = root.querySelector('#' + id);
  el.onclick = () => { const on = !el.classList.contains('on'); el.classList.toggle('on', on); el.setAttribute('aria-checked', on); fn(on); };
}
function armDelete(btn, fn) {
  btn.onclick = () => {
    if (btn.classList.contains('arm')) return fn();
    btn.classList.add('arm'); const old = btn.innerHTML; btn.lastChild.textContent = ' Tocá de nuevo para borrar';
    setTimeout(() => { btn.classList.remove('arm'); btn.innerHTML = old; armDelete(btn, fn); }, 3000);
  };
}

// metrónomo
let taps = [];
function metroSheet() {
  sheet(`<h2>Metrónomo</h2>
    ${tog('mOn', st.metroOn, 'Metrónomo activado')}
    <div class="bpm"><button class="ib" id="mDn" aria-label="Menos"><svg class="i"><use href="#i-minus"/></svg></button><b id="mBpm">${cur.bpm}<small>BPM ${cur.sig >= 6 ? '(corchea)' : ''}</small></b><button class="ib" id="mUp" aria-label="Más"><svg class="i"><use href="#i-plus"/></svg></button></div>
    <div class="rng" style="margin-top:10px"><input type="range" id="mRng" min="30" max="260" value="${cur.bpm}" aria-label="BPM"><button class="btn" id="mTap" style="min-width:96px">Tap</button></div>
    <div class="sec">Compás de esta idea</div>${segB('sig', SIGS, cur.sig)}
    <div class="sec">Subdivisión</div>${segB('sub', [[1, 'Negra'], [2, 'Corcheas'], [3, 'Tresillos'], [4, 'Semicorcheas']], st.subdiv)}
    <div class="sec">Sonido</div>${segB('snd', [['madera', 'Madera'], ['click', 'Click'], ['bip', 'Bip']], st.sound)}
    <div class="sec">Cuenta antes de grabar</div>${segB('ci', [[0, 'Sin cuenta'], [1, '1 compás'], [2, '2 compases']], st.countIn)}
    <div style="margin-top:8px">${tog('mAcc', st.accent, 'Acento en el primer tiempo')}${tog('mRec', st.metroRec, 'Sonar mientras grabo')}${tog('mPlay', st.metroPlay, 'Sonar al reproducir')}</div>
    <div class="sec">Volumen del click</div><div class="rng"><input type="range" id="mVol" min="0" max="1" step="0.05" value="${st.metroVol}"><output id="mVolO">${Math.round(st.metroVol * 100)}%</output></div>
    <p class="hint">El click sale solo por los auriculares y no queda grabado en la toma, salvo que el micrófono lo capte del parlante. Usá auriculares para grabar con click.</p>`, (r) => {
    const setB = (v) => { cur.bpm = clamp(Math.round(v), 30, 300); r.querySelector('#mBpm').firstChild.textContent = cur.bpm; r.querySelector('#mRng').value = cur.bpm; $('#fBpm').value = cur.bpm; saveSoon(); uiTransport(); layout(); draw(); };
    r.querySelector('#mDn').onclick = () => setB(cur.bpm - 1);
    r.querySelector('#mUp').onclick = () => setB(cur.bpm + 1);
    r.querySelector('#mRng').oninput = (e) => setB(+e.target.value);
    r.querySelector('#mTap').onclick = () => {
      const n = performance.now(); taps = taps.filter((x) => n - x < 2500); taps.push(n);
      if (taps.length >= 2) setB(60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1)));
    };
    bindSeg(r, 'sig', (v) => { cur.sig = +v; $('#fSig').value = v; saveSoon(); uiTransport(); });
    bindSeg(r, 'sub', (v) => { st.subdiv = +v; saveSt(); });
    bindSeg(r, 'snd', (v) => { st.sound = v; saveSt(); A.ensure(); A.click(A.ctx.currentTime + 0.05, 2); A.click(A.ctx.currentTime + 0.4, 1); });
    bindSeg(r, 'ci', (v) => { st.countIn = +v; saveSt(); });
    bindTog(r, 'mOn', (v) => { st.metroOn = v; saveSt(); uiTransport(); });
    bindTog(r, 'mAcc', (v) => { st.accent = v; saveSt(); });
    bindTog(r, 'mRec', (v) => { st.metroRec = v; saveSt(); });
    bindTog(r, 'mPlay', (v) => { st.metroPlay = v; saveSt(); });
    r.querySelector('#mVol').oninput = (e) => { st.metroVol = +e.target.value; r.querySelector('#mVolO').textContent = Math.round(st.metroVol * 100) + '%'; saveSt(); };
  });
}

// pista
let pendingDel = null;
function trackSheet(t) {
  const len = () => fmtT(trackLen(t));
  sheet(`<h2>Pista</h2>
    <input class="txt" id="kName" value="${esc(t.name)}" aria-label="Nombre de la pista" autocomplete="off">
    <div class="sec">Volumen</div><div class="rng"><input type="range" id="kVol" min="0" max="1.5" step="0.01" value="${t.gain}"><output id="kVolO">${Math.round(t.gain * 100)}%</output></div>
    <div class="btns" style="margin-top:10px"><button class="btn${t.mute ? ' pri' : ''}" id="kMute">Silenciar</button><button class="btn${t.solo ? ' pri' : ''}" id="kSolo">Solo</button></div>
    <div class="sec">Recortar con el cursor (${fmtT(posNow())}) · duración <span id="kLen">${len()}</span></div>
    <div class="btns"><button class="btn" id="kIn">Inicio aquí</button><button class="btn" id="kOut">Final aquí</button></div>
    <button class="btn wide" id="kReset" style="margin-top:8px">Deshacer recortes</button>
    <div class="sec">Mover la toma · empieza en <span id="kOff">${fmtT(t.offset)}</span></div>
    <div class="nud"><button data-n="-0.1">−100 ms</button><button data-n="-0.01">−10 ms</button><button data-n="0.01">+10 ms</button><button data-n="0.1">+100 ms</button></div>
    <div class="btns" style="margin-top:8px"><button class="btn" id="kToCur">Mover al cursor</button><button class="btn" id="kToBar">Ajustar a compás</button></div>
    <div class="sec">Color</div><div class="sw">${COLORS.map((c) => `<button data-c="${c}" style="background:${c}" class="${c === t.color ? 'on' : ''}" aria-label="Color"></button>`).join('')}</div>
    <div class="list" style="margin-top:14px">
      <button id="kWav"><svg class="i"><use href="#i-down"/></svg>Exportar esta toma (WAV)</button>
      <button id="kDup"><svg class="i"><use href="#i-copy"/></svg>Duplicar pista</button>
      <button id="kDel" class="dan"><svg class="i"><use href="#i-trash"/></svg> Borrar pista</button>
    </div>`, (r) => {
    const upd = () => { r.querySelector('#kLen').textContent = len(); r.querySelector('#kOff').textContent = fmtT(t.offset); saveSoon(); layout(); draw(); if (T.playing) startPlay(posNow()); };
    r.querySelector('#kName').oninput = (e) => { t.name = e.target.value || 'Pista'; saveSoon(); draw(); };
    r.querySelector('#kVol').oninput = (e) => { t.gain = +e.target.value; r.querySelector('#kVolO').textContent = Math.round(t.gain * 100) + '%'; A.syncGains(); saveSoon(); draw(); };
    r.querySelector('#kMute').onclick = (e) => { t.mute = !t.mute; e.target.classList.toggle('pri', t.mute); A.syncGains(); saveSoon(); draw(); };
    r.querySelector('#kSolo').onclick = (e) => { t.solo = !t.solo; e.target.classList.toggle('pri', t.solo); A.syncGains(); saveSoon(); draw(); };
    r.querySelector('#kIn').onclick = () => {
      const p = posNow(); if (p <= t.offset || p >= t.offset + trackLen(t) - 0.05) return toast('Poné el cursor dentro de la toma');
      t.trimStart += p - t.offset; t.offset = p; upd();
    };
    r.querySelector('#kOut').onclick = () => {
      const p = posNow(); if (p <= t.offset + 0.05 || p >= t.offset + trackLen(t)) return toast('Poné el cursor dentro de la toma');
      t.trimEnd = t.trimStart + (p - t.offset); upd();
    };
    r.querySelector('#kReset').onclick = () => { t.offset = Math.max(0, t.offset - t.trimStart); t.trimStart = 0; t.trimEnd = t.dur; upd(); };
    r.querySelector('.nud').onclick = (e) => { const b = e.target.closest('[data-n]'); if (!b) return; t.offset = Math.max(0, t.offset + +b.dataset.n); upd(); };
    r.querySelector('#kToCur').onclick = () => { t.offset = posNow(); upd(); };
    r.querySelector('#kToBar').onclick = () => { const bd = barDur(); t.offset = Math.max(0, Math.round(t.offset / bd) * bd); upd(); };
    r.querySelector('.sw').onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; t.color = b.dataset.c; r.querySelectorAll('.sw button').forEach((x) => x.classList.toggle('on', x === b)); saveSoon(); draw(); };
    r.querySelector('#kWav').onclick = async () => { const b = await loadTrack(t); if (!b) return; const s = Math.floor(t.trimStart * b.sampleRate), e = Math.floor(t.trimEnd * b.sampleRate); deliver(wavBlob([b.getChannelData(0).subarray(s, e)], b.sampleRate), `${cur.title} - ${t.name}.wav`); };
    r.querySelector('#kDup').onclick = async () => {
      const b = await loadTrack(t); if (!b) return;
      const rec = await DB.getA(t.id);
      const n = { ...t, id: uid(), name: t.name + ' (copia)', solo: false, color: COLORS[cur.tracks.length % COLORS.length] };
      await DB.putA(n.id, rec); bufs.set(n.id, b); peaks.set(n.id, peaks.get(t.id));
      cur.tracks.splice(cur.tracks.indexOf(t) + 1, 0, n); V.sel = n.id;
      await saveIdea(); closeSheet(); layout(); draw();
    };
    armDelete(r.querySelector('#kDel'), async () => {
      const idx = cur.tracks.indexOf(t);
      cur.tracks.splice(idx, 1); A.syncGains(); V.sel = null;
      if (T.playing) startPlay(posNow());
      await saveIdea(); closeSheet(); layout(); draw();
      const idea = cur;
      if (pendingDel) pendingDel.fin();
      const timer = setTimeout(() => fin(), 7000);
      const fin = () => { clearTimeout(timer); DB.delA(t.id); bufs.delete(t.id); peaks.delete(t.id); pendingDel = null; };
      pendingDel = { fin };
      toast(`“${t.name}” borrada`, 'Deshacer', async () => {
        clearTimeout(timer); pendingDel = null;
        idea.tracks.splice(idx, 0, t); await saveIdea(idea);
        if (cur === idea) { A.syncGains(); layout(); draw(); }
      }, 7000);
    });
  });
}

// marcador
function markerSheet(m) {
  sheet(`<h2>Marcador · ${fmtT(m.t)}</h2>
    <input class="txt" id="xName" value="${esc(m.label)}" aria-label="Nombre" autocomplete="off">
    <div class="sec">Sección</div><div class="seg" id="xPre">${SECTIONS.map((s) => `<button class="${s === m.label ? 'on' : ''}">${s}</button>`).join('')}</div>
    <div class="sec">Color</div><div class="sw">${COLORS.map((c) => `<button data-c="${c}" style="background:${c}" class="${c === m.color ? 'on' : ''}" aria-label="Color"></button>`).join('')}</div>
    <div class="list" style="margin-top:14px">
      <button id="xGo"><svg class="i f"><use href="#i-play"/></svg>Ir y reproducir desde acá</button>
      <button id="xLoop"><svg class="i"><use href="#i-loop"/></svg>Repetir esta sección</button>
      <button id="xMove"><svg class="i"><use href="#i-flag"/></svg>Mover al cursor (${fmtT(posNow())})</button>
      <button id="xDel" class="dan"><svg class="i"><use href="#i-trash"/></svg> Borrar marcador</button>
    </div>`, (r) => {
    const set = (v) => { m.label = v.slice(0, 24) || 'Marca'; saveSoon(); uiTransport(); };
    r.querySelector('#xName').oninput = (e) => set(e.target.value);
    r.querySelector('#xPre').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; r.querySelector('#xName').value = b.textContent; r.querySelectorAll('#xPre button').forEach((x) => x.classList.toggle('on', x === b)); set(b.textContent); };
    r.querySelector('.sw').onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; m.color = b.dataset.c; r.querySelectorAll('.sw button').forEach((x) => x.classList.toggle('on', x === b)); saveSoon(); uiTransport(); };
    r.querySelector('#xGo').onclick = () => { closeSheet(); V.pos = m.t; tl.scrollLeft = Math.max(0, m.t * V.pps - 20); A.ensure(); startPlay(m.t); };
    r.querySelector('#xLoop').onclick = () => { const s = sectionAt(m.t); V.loopR = [s.a, s.b]; V.loop = true; V.pos = s.a; closeSheet(); A.ensure(); startPlay(s.a); toast('Repetir: ' + m.label); };
    r.querySelector('#xMove').onclick = () => { m.t = posNow(); saveSoon(); closeSheet(); uiTransport(); };
    armDelete(r.querySelector('#xDel'), () => { cur.markers = cur.markers.filter((x) => x !== m); V.loop = false; saveSoon(); closeSheet(); uiTransport(); });
  });
}

// menú de idea
$('#bIdeaMenu').onclick = () => {
  sheet(`<h2>${esc(cur.title)}</h2><div class="list">
    <button id="iMix"><svg class="i"><use href="#i-down"/></svg>Exportar mezcla (WAV)</button>
    ${navigator.share ? '<button id="iShare"><svg class="i"><use href="#i-share"/></svg>Compartir mezcla</button>' : ''}
    <button id="iTxt"><svg class="i"><use href="#i-copy"/></svg>Copiar letra y acordes</button>
    <button id="iDup"><svg class="i"><use href="#i-copy"/></svg>Duplicar idea (nueva versión)</button>
    <button id="iDel" class="dan"><svg class="i"><use href="#i-trash"/></svg> Borrar idea</button></div>
    <p class="hint">Solo se mezclan las pistas que suenan (respeta silencio, solo y volumen).</p>`, (r) => {
    r.querySelector('#iMix').onclick = async () => { toast('Mezclando…'); const b = await mixdown(); if (b) deliver(b, cur.title + '.wav'); };
    const sh = r.querySelector('#iShare');
    if (sh) sh.onclick = async () => {
      const b = await mixdown(); if (!b) return;
      const f = new File([b], cur.title.replace(/[\\/:*?"<>|]/g, '') + '.wav', { type: 'audio/wav' });
      try { if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: cur.title }); else deliver(b, f.name); } catch (e) {}
    };
    r.querySelector('#iTxt').onclick = async () => {
      const txt = [cur.title, `${cur.bpm} BPM · ${SIGS.find((s) => s[0] === cur.sig)[1]}${cur.key !== '—' ? ' · ' + cur.key : ''}`, '', cur.chords, '', cur.lyrics, cur.notes ? '\n' + cur.notes : ''].join('\n').trim();
      try { await navigator.clipboard.writeText(txt); toast('Copiado'); } catch (e) { toast('No se pudo copiar'); }
    };
    r.querySelector('#iDup').onclick = async () => {
      const src = cur, n = JSON.parse(JSON.stringify(src));
      n.id = uid(); n.title = src.title + ' (v2)'; n.created = Date.now();
      for (const t of n.tracks) { const old = t.id; t.id = uid(); const a = await DB.getA(old); if (a) await DB.putA(t.id, a); }
      await saveIdea(n);
      closeSheet(); await sleep(60);
      history.back(); await sleep(60); await leaving;
      openIdea(n);
    };
    armDelete(r.querySelector('#iDel'), async () => {
      const i = cur;
      for (const t of i.tracks) await DB.delA(t.id);
      await DB.del(i.id);
      ideas = ideas.filter((x) => x.id !== i.id);
      i.tracks = []; cur = i;
      stopPlay(); releaseMic();
      closeSheet(); await sleep(60);
      cur = null; history.back();
      $('#idea').hidden = true; $('#lib').hidden = false; renderLib();
      toast('Idea borrada');
    });
  });
};

// ajustes
$('#bSet').onclick = async () => {
  let est = '';
  try { const e = await navigator.storage.estimate(); est = `Usando ${(e.usage / 1048576).toFixed(1)} MB de ${(e.quota / 1073741824).toFixed(1)} GB disponibles.`; } catch (e) {}
  let pers = false; try { pers = await navigator.storage.persisted(); } catch (e) {}
  A.ensure();
  const auto = Math.round(((A.ctx.outputLatency || 0) + (A.ctx.baseLatency || 0) + 0.01) * 1000);
  sheet(`<h2>Ajustes</h2>
    <div class="sec">Calidad de grabación</div>${segB('q', [['alta', 'Alta (48 kHz)'], ['estandar', 'Estándar (24 kHz)']], st.quality)}
    <p class="hint">Estándar ocupa la mitad y alcanza para voz y bocetos. Alta conviene para instrumentos.</p>
    <div class="sec">Compensación de latencia</div>
    <div class="rng"><input type="range" id="sLat" min="0" max="400" step="1" value="${st.latencyMs ?? auto}"><output id="sLatO">${st.latencyMs ?? auto} ms</output></div>
    <button class="btn wide" id="sAuto" style="margin-top:6px">${st.latencyMs == null ? 'Automática (' + auto + ' ms)' : 'Volver a automática (' + auto + ' ms)'}</button>
    <p class="hint">Corre cada toma nueva hacia atrás para que quede a tiempo con las anteriores. Si las capas te quedan atrasadas, subí el valor; si quedan adelantadas, bajalo. Con auriculares Bluetooth suele hacer falta 150–300 ms.</p>
    <div class="sec">Almacenamiento</div><p class="hint" style="margin-top:0">${esc(est)} ${pers ? 'Protegido: el navegador no lo borrará solo.' : 'Exportá en WAV lo que no quieras perder.'}</p>
    <p class="hint">Todo se guarda en este teléfono, sin cuenta ni internet. Si borrás los datos del navegador o desinstalás, se pierden las ideas.</p>`, (r) => {
    bindSeg(r, 'q', (v) => { st.quality = v; saveSt(); });
    r.querySelector('#sLat').oninput = (e) => { st.latencyMs = +e.target.value; r.querySelector('#sLatO').textContent = st.latencyMs + ' ms'; r.querySelector('#sAuto').textContent = 'Volver a automática (' + auto + ' ms)'; saveSt(); };
    r.querySelector('#sAuto').onclick = (e) => { st.latencyMs = null; saveSt(); r.querySelector('#sLat').value = auto; r.querySelector('#sLatO').textContent = auto + ' ms'; e.target.textContent = 'Automática (' + auto + ' ms)'; };
  });
};

// ───────────────────────── exportar
async function mixdown() {
  const d = ideaDur();
  if (d < 0.05) { toast('No hay audio para exportar'); return null; }
  await Promise.all(cur.tracks.map(loadTrack));
  const sr = 48000;
  const oc = new OfflineAudioContext(2, Math.ceil(d * sr) + 1, sr);
  for (const t of cur.tracks) {
    if (!audible(t)) continue;
    const b = bufs.get(t.id); if (!b) continue;
    const s = oc.createBufferSource(), g = oc.createGain();
    s.buffer = b; g.gain.value = t.gain; s.connect(g); g.connect(oc.destination);
    s.start(t.offset, t.trimStart, trackLen(t));
  }
  const out = await oc.startRendering();
  const L = out.getChannelData(0), Rr = out.getChannelData(1);
  let pk = 0; for (let i = 0; i < L.length; i++) pk = Math.max(pk, Math.abs(L[i]));
  if (pk > 0.98) { const k = 0.98 / pk; for (let i = 0; i < L.length; i++) { L[i] *= k; Rr[i] *= k; } }
  return wavBlob([L, Rr], sr);
}
function wavBlob(chs, sr) {
  const n = chs[0].length, nc = chs.length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true); v.setUint32(24, sr, true);
  v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * nc * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { v.setInt16(o, clamp(Math.round(chs[c][i] * 32767), -32768, 32767), true); o += 2; }
  return new Blob([buf], { type: 'audio/wav' });
}
function deliver(blob, name) {
  name = name.replace(/[\\/:*?"<>|]/g, '-');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  toast('Guardado en Descargas: ' + name);
}

// ───────────────────────── notas
function fillNotes() {
  $('#fBpm').value = cur.bpm;
  $('#fSig').innerHTML = SIGS.map(([v, l]) => `<option value="${v}"${v === cur.sig ? ' selected' : ''}>${l}</option>`).join('');
  $('#fKey').innerHTML = KEYS.map((k) => `<option${k === cur.key ? ' selected' : ''}>${k}</option>`).join('');
  $('#fTags').value = cur.tags.join(', ');
  $('#fChords').value = cur.chords; $('#fLyrics').value = cur.lyrics; $('#fNotes').value = cur.notes;
}
$('#fBpm').onchange = (e) => { const v = +e.target.value; if (v >= 30 && v <= 300) { cur.bpm = Math.round(v); saveSoon(); uiTransport(); } else e.target.value = cur.bpm; };
$('#fSig').onchange = (e) => { cur.sig = +e.target.value; saveSoon(); uiTransport(); };
$('#fKey').onchange = (e) => { cur.key = e.target.value; saveSoon(); };
$('#fTags').oninput = (e) => { cur.tags = [...new Set(e.target.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))]; saveSoon(); };
for (const [id, k] of [['#fChords', 'chords'], ['#fLyrics', 'lyrics'], ['#fNotes', 'notes']]) $(id).oninput = (e) => { cur[k] = e.target.value; saveSoon(); };
$('#ideaTitle').oninput = (e) => { cur.title = e.target.value.trim() || 'Sin título'; saveSoon(); };
function setTab(n) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === n));
  $('#pistas').hidden = n !== 'pistas'; $('#notas').hidden = n !== 'notas';
  if (n === 'pistas') requestAnimationFrame(() => { layout(); draw(); });
}
document.querySelector('.tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); };

// ───────────────────────── biblioteca: eventos
$('#q').oninput = renderLib;
$('#tagChips').onclick = (e) => { const b = e.target.closest('[data-tag]'); if (!b) return; V.filterTag = V.filterTag === b.dataset.tag ? null : b.dataset.tag; renderLib(); };
$('#list').onclick = (e) => { const li = e.target.closest('[data-id]'); if (!li) return; A.ensure(); const i = ideas.find((x) => x.id === li.dataset.id); if (i) openIdea(i); };
$('#bNew').onclick = async () => { A.ensure(); const i = newIdea(); await saveIdea(i); openIdea(i); };
$('#bQuick').onclick = async () => { A.ensure(); const i = newIdea(); await saveIdea(i); await openIdea(i); const ci = st.countIn; st.countIn = 0; await startRec(); st.countIn = ci; };
$('#bBack').onclick = () => history.back();

// ───────────────────────── aviso
let toastT = 0;
function toast(msg, act, fn, ms = 2600) {
  $('#toastMsg').textContent = msg;
  const b = $('#toastAct'); b.hidden = !act; b.textContent = act || '';
  b.onclick = () => { $('#toast').hidden = true; fn && fn(); };
  $('#toast').hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { $('#toast').hidden = true; }, act ? Math.max(ms, 4500) : ms);
}

// ───────────────────────── arranque
window.addEventListener('resize', () => { if (cur) { layout(); draw(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && cur) saveIdea(); });
(async () => {
  try { await DB.open(); ideas = await DB.all(); }
  catch (e) { toast('Este navegador no permite guardar datos.'); }
  renderLib();
  requestAnimationFrame(frame);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.__maqueta = { st, V, T, R, get cur() { return cur; }, ideas: () => ideas, posNow };
})();
}
