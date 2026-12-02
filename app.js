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
const DEF = { quality: 'alta', latencyMs: null, sound: 'madera', accent: true, subdiv: 1, countIn: 1, metroPlay: false, metroRec: true, metroVol: 0.7, metroOn: true, snap: true, hinted: false, syncMs: null, clickWhen: 'siempre', visual: true, a4: 440, tunePreset: 'std', playVol: 2, level: true, mic: 'auto' };
let st = { ...DEF };
try { Object.assign(st, JSON.parse(localStorage.getItem('maqueta.st') || '{}')); } catch (e) {}
// modo de audio: "estable" (búfer amplio, sin cortes; la latencia se compensa) o "baja" (búfer mínimo).
// Quien ya había calibrado sigue en "baja" para no desalinear sus tomas.
if (!st.audioMode) { st.audioMode = st.latencyMs != null ? 'baja' : 'estable'; try { localStorage.setItem('maqueta.st', JSON.stringify(st)); } catch (e) {} }
const saveSt = () => { try { localStorage.setItem('maqueta.st', JSON.stringify(st)); } catch (e) {} };

// ───────────────────────── base de datos
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('maqueta', 2);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('ideas')) d.createObjectStore('ideas', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('audio')) d.createObjectStore('audio');
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      };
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
  getM(k) { return this.run('meta', 'readonly', (s) => s.get(k)); },
  putM(k, v) { return this.run('meta', 'readwrite', (s) => { s.put(v, k); }); },
  delM(k) { return this.run('meta', 'readwrite', (s) => { s.delete(k); }); },
};

// ───────────────────────── carpeta del teléfono
// Cada idea se guarda en una subcarpeta "Título [id]" con idea.json y una toma .wav por cada audio.
// La base del navegador es la copia de trabajo; la carpeta es la copia que sobrevive a borrar los datos.
const FS = {
  dir: null, state: 'none', names: new Map(), q: Promise.resolve(), timers: new Map(), last: 0, err: '',
  supported: typeof window.showDirectoryPicker === 'function',
  async init() {
    if (!this.supported) { this.state = 'unsupported'; return; }
    let h = null; try { h = await DB.getM('dir'); } catch (e) {}
    if (!h) { this.state = 'none'; return; }
    this.dir = h;
    let p = 'prompt'; try { p = await h.queryPermission({ mode: 'readwrite' }); } catch (e) {}
    if (p === 'granted') await this.connect(h); else this.state = 'prompt';
  },
  async pick() {
    let h;
    try { h = await window.showDirectoryPicker({ id: 'maqueta', mode: 'readwrite', startIn: 'music' }); }
    catch (e) {
      if (e.name === 'AbortError') return false;
      h = await window.showDirectoryPicker({ mode: 'readwrite' });
    }
    await DB.putM('dir', h);
    await this.connect(h);
    return true;
  },
  async reconnect() {
    if (!this.dir) return this.pick();
    const p = await this.dir.requestPermission({ mode: 'readwrite' });
    if (p === 'granted') { await this.connect(this.dir); return true; }
    return false;
  },
  async forget() { this.dir = null; this.state = 'none'; this.names.clear(); await DB.delM('dir'); uiSync(); },
  async connect(h) {
    this.dir = h; this.state = 'ok'; this.err = '';
    await this.scan();
    await this.applyDeletes();   // lo que borraste con la carpeta desconectada se borra ahora también de la carpeta
    const n = await this.importMissing();
    if (n) { renderLib(); toast(n === 1 ? 'Se recuperó 1 idea de la carpeta' : `Se recuperaron ${n} ideas de la carpeta`); }
    await this.syncAll();
    uiSync();
  },
  async scan() {
    this.names.clear();
    for await (const [name, h] of this.dir.entries()) {
      const m = h.kind === 'directory' && name.match(/\[([a-z0-9]+)\]$/);
      if (m) this.names.set(m[1], name);
    }
  },
  run(fn) {
    this.q = this.q.then(fn).then(() => { this.last = Date.now(); uiSync(); }).catch((e) => {
      console.warn('carpeta', e);
      if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) this.state = 'prompt';
      else if (e && e.name === 'NotFoundError') { this.state = 'prompt'; this.err = 'No encuentro la carpeta: elegila de nuevo.'; }
      else this.err = 'Error al guardar en la carpeta: ' + (e && e.message || e);
      uiSync();
    });
    return this.q;
  },
  wanted(i) { return (i.title || 'Idea').replace(/[\\/:*?"<>|\[\]]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 48) + ' [' + i.id + ']'; },
  folderName(i) {
    let n = this.names.get(i.id);
    if (!n) { n = this.wanted(i); this.names.set(i.id, n); }
    return n;
  },
  // guardar con una pequeña espera, para no escribir en cada tecla
  later(i, ms = 1200) {
    if (this.state !== 'ok') return;
    clearTimeout(this.timers.get(i.id));
    this.timers.set(i.id, setTimeout(() => { this.timers.delete(i.id); this.saveIdea(i); }, ms));
  },
  saveIdea(i) {
    if (this.state !== 'ok') return Promise.resolve();
    return this.run(async () => {
      let d = await this.dir.getDirectoryHandle(this.folderName(i), { create: true });
      const want = this.wanted(i);
      if (this.names.get(i.id) !== want && typeof d.move === 'function') {   // si cambiaste el título, renombrar la subcarpeta
        try { await d.move(want); this.names.set(i.id, want); d = await this.dir.getDirectoryHandle(want); } catch (e) {}
      }
      const keys = new Set(allClips(i).map((c) => c.audio));
      const have = new Set();
      for await (const [name] of d.entries()) have.add(name);
      for (const k of keys) {
        if (have.has(k + '.wav')) continue;
        const a = await DB.getA(k);
        if (a) await writeFile(d, k + '.wav', wavFromPcm(a));
      }
      await writeFile(d, 'idea.json', new Blob([JSON.stringify(i, (k, v) => (k === '_hit' ? undefined : v), 1)], { type: 'application/json' }));
      for (const name of have) if (name.endsWith('.wav') && !keys.has(name.slice(0, -4))) await d.removeEntry(name).catch(() => {});
    });
  },
  // Registro de ideas borradas: así un borrado hecho sin la carpeta conectada se aplica al reconectar,
  // en lugar de que la idea vuelva a aparecer desde la carpeta.
  async tombs() { try { return (await DB.getM('borradas')) || []; } catch (e) { return []; } },
  async setTombs(a) { try { await DB.putM('borradas', a.slice(-500)); } catch (e) {} },
  async deleteIdea(i) {
    const t = await this.tombs();
    if (!t.includes(i.id)) { t.push(i.id); await this.setTombs(t); }
    if (this.state !== 'ok') return;
    await this.applyDeletes();
  },
  async applyDeletes() {
    if (this.state !== 'ok') return;
    const t = await this.tombs(); if (!t.length) return;
    const left = [];
    for (const id of t) {
      const n = this.names.get(id);
      if (!n) continue;                       // ya no está en la carpeta: listo
      try { await this.dir.removeEntry(n, { recursive: true }); this.names.delete(id); }
      catch (e) { left.push(id); }            // no se pudo: reintentar la próxima vez
    }
    await this.setTombs(left);
  },
  syncAll() { return Promise.all(ideas.map((i) => this.saveIdea(i))); },
  // trae de la carpeta las ideas que faltan o que están más nuevas allá
  async importMissing() {
    let n = 0;
    const gone = new Set(await this.tombs());
    for (const [id, name] of this.names) {
      if (gone.has(id)) continue;
      try {
        const d = await this.dir.getDirectoryHandle(name);
        const j = migrate(JSON.parse(await (await (await d.getFileHandle('idea.json')).getFile()).text()));
        const local = ideas.find((x) => x.id === j.id);
        if (local && (local.updated || 0) >= (j.updated || 0)) continue;
        for (const k of new Set(allClips(j).map((c) => c.audio))) {
          if (await DB.getA(k)) continue;
          const f = await (await d.getFileHandle(k + '.wav')).getFile();
          await DB.putA(k, parseWav(await f.arrayBuffer()));
        }
        await DB.put(j);
        const at = ideas.findIndex((x) => x.id === j.id);
        if (at < 0) ideas.push(j); else ideas[at] = j;
        n++;
      } catch (e) { console.warn('no se pudo importar', name, e); }
    }
    return n;
  },
};
async function writeFile(dir, name, blob) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
}
function wavFromPcm(a) {
  const pcm = new Int16Array(a.pcm), n = pcm.length, ch = a.ch || 1, h = new DataView(new ArrayBuffer(44));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); h.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); h.setUint16(22, ch, true); h.setUint32(24, a.sr, true); h.setUint32(28, a.sr * 2 * ch, true);
  h.setUint16(32, 2 * ch, true); h.setUint16(34, 16, true); w(36, 'data'); h.setUint32(40, n * 2, true);
  return new Blob([h.buffer, pcm.buffer], { type: 'audio/wav' });
}
function parseWav(buf) {
  const v = new DataView(buf); let o = 12, sr = 48000, ch = 1, data = null;
  while (o + 8 <= v.byteLength) {
    const id = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3)), len = v.getUint32(o + 4, true);
    if (id === 'fmt ') { ch = v.getUint16(o + 10, true); sr = v.getUint32(o + 12, true); }
    if (id === 'data') { data = [o + 8, Math.min(len, v.byteLength - o - 8)]; break; }
    o += 8 + len + (len & 1);
  }
  if (!data) throw new Error('WAV sin datos');
  const all = new Int16Array(buf.slice(data[0], data[0] + (data[1] & ~1)));
  if (ch <= 2) return { pcm: all.buffer, sr, ch };
  const st2 = new Int16Array(Math.floor(all.length / ch) * 2);
  for (let i = 0; i < st2.length / 2; i++) { st2[2 * i] = all[i * ch]; st2[2 * i + 1] = all[i * ch + 1]; }
  return { pcm: st2.buffer, sr, ch: 2 };
}
// En Android el permiso de la carpeta vuelve a "preguntar" en cada apertura. Pedirlo requiere un toque del
// usuario, así que se aprovecha el primer toque en cualquier parte: si Chrome ya lo tiene guardado, no aparece nada.
let autoArmed = false, autoTried = false;
function armAutoReconnect() {
  if (autoArmed || autoTried || FS.state !== 'prompt' || !FS.dir) return;
  autoArmed = true;
  const h = async () => {
    document.removeEventListener('click', h, true); document.removeEventListener('touchend', h, true);
    autoArmed = false; autoTried = true;
    if (FS.state !== 'prompt' || FS.busy) return;
    FS.busy = true;
    try { const p = await FS.dir.requestPermission({ mode: 'readwrite' }); if (p === 'granted') await FS.connect(FS.dir); } catch (e) {}
    FS.busy = false; uiSync();
  };
  document.addEventListener('click', h, true); document.addEventListener('touchend', h, true);
}
function uiSync() {
  armAutoReconnect();
  const el = document.getElementById('syncBar'); if (!el) return;
  const name = FS.dir ? FS.dir.name : '';
  let txt, cls, act = '';
  if (FS.state === 'ok') { cls = FS.err ? 'warn' : 'ok'; txt = FS.err || `Guardando en la carpeta “${name}”`; }
  else if (FS.state === 'prompt') { cls = 'warn'; txt = FS.err || `Tocá para seguir guardando en “${name}”`; act = 'Conectar'; }
  else if (FS.state === 'unsupported') { cls = 'warn'; txt = 'Este navegador no puede guardar en carpetas: actualizá Chrome'; }
  else { cls = 'warn'; txt = 'Las ideas solo están en el navegador'; act = 'Elegir carpeta'; }
  el.className = 'syncbar ' + cls;
  el.innerHTML = `<i></i><span>${esc(txt)}</span>${act ? `<button id="syncAct">${act}</button>` : ''}`;
  const b = el.querySelector('#syncAct');
  if (b) b.onclick = () => folderAction();
  const sf = document.getElementById('sFolder'); if (sf) sf.innerHTML = folderHtml();
}
async function folderAction(kind) {
  if (FS.busy) return;
  try {
    const ok = kind === 'pick' || FS.state !== 'prompt' ? await FS.pick() : await FS.reconnect();
    if (ok) toast('Listo: las ideas se guardan en la carpeta');
  } catch (e) { toast('No se pudo usar esa carpeta. Probá crear una nueva dentro de Música o Documentos.'); }
  uiSync();
}
function folderHtml() {
  const name = FS.dir ? esc(FS.dir.name) : '';
  if (FS.state === 'unsupported') return `<p class="hint" style="margin-top:0">Tu navegador no permite guardar en carpetas del teléfono. Actualizá Chrome (versión 132 o más nueva).</p>`;
  if (FS.state === 'ok') return `<p class="hint" style="margin-top:0">Guardando en <b>${name}</b>${FS.last ? ' · última copia ' + new Date(FS.last).toLocaleTimeString().slice(0, 5) : ''}.${FS.err ? ' ' + esc(FS.err) : ''}</p>
    <div class="btns"><button class="btn" id="fSyncNow">Guardar todo ahora</button><button class="btn" id="fChange">Cambiar carpeta</button></div>
    <button class="btn wide dan" id="fForget" style="margin-top:8px">Dejar de usar la carpeta</button>`;
  if (FS.state === 'prompt') return `<p class="hint" style="margin-top:0">Android pide confirmar el permiso de <b>${name}</b> otra vez.</p><button class="btn wide pri" id="fReconn">Reconectar carpeta</button><button class="btn wide" id="fChange" style="margin-top:8px">Elegir otra carpeta</button>`;
  return `<button class="btn wide pri" id="fPick">Elegir carpeta…</button>`;
}

// ───────────────────────── estado
let ideas = [];
let cur = null;           // idea abierta
const V = { pps: 40, pos: 0, sel: null, loop: false, loopR: null, filterTag: null, touching: false, drag: null };
const bufs = new Map();   // clave de audio -> AudioBuffer
const peaks = new Map();  // clave de audio -> Float32Array (100 por segundo)
const PPS = 100;

// Una pista tiene fragmentos (clips). Cada clip apunta a un audio grabado y muestra una porción [trimStart, trimEnd] en "offset".
const clipLen = (c) => c.trimEnd - c.trimStart;
const clipEnd = (c) => c.offset + clipLen(c);
const allClips = (i = cur) => i.tracks.flatMap((t) => t.clips);
const trackEnd = (t) => t.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);
const ideaDur = (i = cur) => allClips(i).reduce((m, c) => Math.max(m, clipEnd(c)), 0);
function migrate(i) {
  for (const t of i.tracks) {
    if (t.clips) continue;
    t.clips = [{ id: uid(), audio: t.id, offset: t.offset, trimStart: t.trimStart, trimEnd: t.trimEnd, dur: t.dur, sr: t.sr }];
    for (const k of ['offset', 'trimStart', 'trimEnd', 'dur', 'sr']) delete t[k];
  }
  return i;
}
function selected() {
  if (!V.sel || !cur) return null;
  const t = cur.tracks.find((x) => x.id === V.sel.t); if (!t) return null;
  const c = t.clips.find((x) => x.id === V.sel.c); if (!c) return null;
  return { t, c };
}
// deshacer: instantáneas de pistas y marcadores (el audio no se borra mientras la idea está abierta)
let undoStack = [];
const sessionAudio = new Set();
function snap() {
  undoStack.push(JSON.stringify({ tracks: cur.tracks, markers: cur.markers }));
  if (undoStack.length > 80) undoStack.shift();
  $('#bUndo').disabled = false;
}
function undo() {
  const s = undoStack.pop(); $('#bUndo').disabled = !undoStack.length;
  if (!s || !cur) return;
  const o = JSON.parse(s); cur.tracks = o.tracks; cur.markers = o.markers;
  if (!selected()) V.sel = null;
  A.syncGains(); saveSoon();
  if (T.playing && !R.on) startPlay(posNow());
  layout(); uiTransport();
}
const snapT = (t) => { if (!st.snap) return t; const b = beatDur() / 2; return Math.round(t / b) * b; };
const beatDur = () => 60 / cur.bpm;   // en 6/8 y 7/8 el BPM cuenta corcheas
const barDur = () => beatDur() * cur.sig;
const anySolo = () => cur.tracks.some((t) => t.solo);
const audible = (t) => !t.mute && (!anySolo() || t.solo);

// ───────────────────────── motor de audio
const A = {
  ctx: null, master: null, metroOut: null, gains: new Map(),
  ensure() {
    if (!this.ctx) {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: st.audioMode === 'baja' ? 'interactive' : 'playback' });
      // salida de escucha: pistas → refuerzo de volumen → limitador → parlante (no toca lo grabado)
      this.master = this.ctx.createGain();
      this.boost = this.ctx.createGain(); this.boost.gain.value = st.playVol;
      this.lim = this.ctx.createDynamicsCompressor();
      this.lim.threshold.value = -2; this.lim.knee.value = 2; this.lim.ratio.value = 20; this.lim.attack.value = 0.002; this.lim.release.value = 0.12;
      this.master.connect(this.boost); this.boost.connect(this.lim); this.lim.connect(this.ctx.destination);
      this.metroOut = this.ctx.createGain(); this.metroOut.connect(this.ctx.destination);
      this.noise = this.ctx.createBuffer(1, 2048, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  gainFor(t) {
    let g = this.gains.get(t.id);
    if (!g) {
      g = this.ctx.createGain();
      g._p = this.ctx.createStereoPanner(); g._p.pan.value = t.pan || 0;
      g.connect(g._p); g._p.connect(this.master); this.gains.set(t.id, g);
    }
    return g;
  },
  syncGains() {
    if (!this.ctx || !cur) return;
    for (const t of cur.tracks) {
      const g = this.gainFor(t), now = this.ctx.currentTime;
      g.gain.setTargetAtTime(audible(t) ? t.gain : 0, now, 0.015);
      g._p.pan.setTargetAtTime(t.pan || 0, now, 0.015);
    }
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

async function loadAudio(key) {
  if (bufs.has(key)) return bufs.get(key);
  const rec = await DB.getA(key);
  if (!rec) return null;
  const pcm = new Int16Array(rec.pcm), ch = rec.ch || 1, n = Math.floor(pcm.length / ch);
  const b = new AudioBuffer({ length: Math.max(1, n), numberOfChannels: ch, sampleRate: rec.sr });
  const chans = [];
  for (let c = 0; c < ch; c++) { const f = b.getChannelData(c); for (let i = 0; i < n; i++) f[i] = pcm[i * ch + c] / 32768; chans.push(f); }
  bufs.set(key, b);
  peaks.set(key, calcPeaks(chans, rec.sr));
  return b;
}
// nivelación al escuchar: cada toma se sube hasta un pico de 0,8 (máximo ×6); nunca se baja ni se modifica el archivo
const levels = new Map();
function levelOf(key) {
  if (!st.level) return 1;
  if (levels.has(key)) return levels.get(key);
  const p = peaks.get(key); if (!p) return 1;
  let m = 0; for (let i = 0; i < p.length; i++) if (p[i] > m) m = p[i];
  const g = clamp(0.8 / Math.max(m, 1e-4), 1, 6);
  levels.set(key, g); return g;
}
function calcPeaks(chans, sr) {
  if (!Array.isArray(chans)) chans = [chans];
  const len = chans[0].length, blk = sr / PPS, n = Math.ceil(len / blk), p = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let m = 0; const a = Math.floor(k * blk), b = Math.min(len, Math.floor((k + 1) * blk));
    for (const f of chans) for (let i = a; i < b; i++) { const v = f[i] < 0 ? -f[i] : f[i]; if (v > m) m = v; }
    p[k] = m;
  }
  return p;
}

// ───────────────────────── transporte
const T = { playing: false, segs: [], srcs: [], timer: 0, metroUpTo: 0, loop: null, rec: false, wake: null };

function metroActive() { return st.metroOn && (T.rec ? st.metroRec : st.metroPlay); }
// ¿el click suena por el parlante/auriculares? (si no, solo se ve el pulso)
function clickAudible() { return st.clickWhen === 'siempre' || (st.clickWhen === 'reproducir' && !T.rec); }
function inCountIn() { return T.playing && T.segs.some((s) => s.pre) && posNow() < T.from; }

function scheduleSeg(seg) {
  if (seg.pre) return;
  const c = A.ctx;
  for (const t of cur.tracks) for (const k of t.clips) {
    const b = bufs.get(k.audio); if (!b) continue;
    const a = k.offset, e = clipEnd(k);
    const x = Math.max(a, seg.t0), y = Math.min(e, seg.t1);
    if (y - x < 0.005) continue;
    const s = c.createBufferSource(); s.buffer = b;
    const lv = c.createGain(); lv.gain.value = levelOf(k.audio);
    s.connect(lv); lv.connect(A.gainFor(t));
    s.start(seg.c0 + (x - seg.t0), k.trimStart + (x - a), y - x);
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
  const sounding = clickAudible() && (metroActive() || T.segs.some((s) => s.pre));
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

// Retraso entre que el audio se procesa y que llega al oído (parlante, auriculares, Bluetooth).
function autoLag() { const c = A.ctx; return c ? (c.outputLatency || 0) + (c.baseLatency || 0) : 0; }
function outLag() { return st.syncMs != null ? st.syncMs / 1000 : autoLag(); }
// Posición que se está ESCUCHANDO ahora (el cursor la sigue a ella, no al audio que se está procesando).
function posNow() {
  if (!T.playing) return V.pos;
  const now = A.ctx.currentTime - outLag();
  let seg = T.segs[0];
  for (const s of T.segs) if (s.c0 <= now) seg = s;
  const p = seg.t0 + (now - seg.c0);
  return seg.pre ? p : Math.max(seg.t0, p);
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
  R.stream = await openMicStream();
  if (!R.loaded) { await c.audioWorklet.addModule('rec-worklet.js'); R.loaded = true; }
  R.src = c.createMediaStreamSource(R.stream);
  R.node = new AudioWorkletNode(c, 'rec', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const z = c.createGain(); z.gain.value = 0;
  R.src.connect(R.node); R.node.connect(z); z.connect(c.destination);
  R.node.port.onmessage = (e) => onRecMsg(e.data);
}
// ───────── elección del micrófono
// 'auto' = el del teléfono (evita el de auriculares Bluetooth); 'sistema' = el que elija Android; o la etiqueta de un micrófono.
const MIC_OPTS = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
const isHeadsetMic = (l) => /bluetooth|headset|hands-?free|auricular|buds|pods|airpods|\bbt\b|sco/i.test(l || '');
async function listMics() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch (e) { return []; }
}
async function openMicStream() {
  let s = await navigator.mediaDevices.getUserMedia({ audio: MIC_OPTS });
  if (st.mic === 'sistema') return s;
  const mics = await listMics();
  const curId = s.getAudioTracks()[0].getSettings().deviceId;
  let want = null;
  if (st.mic === 'auto') {
    const curMic = mics.find((d) => d.deviceId === curId);
    const curLabel = (curMic && curMic.label) || s.getAudioTracks()[0].label;
    if (isHeadsetMic(curLabel)) want = mics.find((d) => d.label && !isHeadsetMic(d.label) && d.deviceId !== 'default' && d.deviceId !== 'communications');
  } else {
    want = mics.find((d) => d.label === st.mic);
  }
  if (want && want.deviceId !== curId) {
    s.getTracks().forEach((t) => t.stop());
    s = await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_OPTS, deviceId: { exact: want.deviceId } } });
  }
  const lab = s.getAudioTracks()[0].label;
  if (isHeadsetMic(lab) && !R.warned) { R.warned = true; toast('Grabando con el micrófono del auricular. Mirá Ajustes → Micrófono.', null, null, 5000); }
  return s;
}
function micInUse() { return R.stream && R.stream.active ? R.stream.getAudioTracks()[0].label || 'Micrófono' : ''; }

function releaseMic() {
  if (R.on) return;
  try { R.src && R.src.disconnect(); R.node && R.node.disconnect(); } catch (e) {}
  if (R.stream) R.stream.getTracks().forEach((t) => t.stop());
  R.stream = R.node = R.src = null;
  setMeter(0);
}
function onRecMsg(m) {
  if (m.p !== undefined) setMeter(m.p);
  if (R.calMode) { if (m.d) R.calBuf.push(m); if (m.end && R.endWait) { R.endWait(); R.endWait = null; } return; }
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
  const aid = uid();
  const clip = { id: uid(), audio: aid, offset: Math.max(0, R.from - lat), trimStart: Math.max(0, lat - R.from), trimEnd: dur, dur, sr: rate };
  if (clipLen(clip) < 0.1) { toast('Toma demasiado corta'); return; }
  const t = { id: uid(), name: 'Toma ' + (cur.takeN = (cur.takeN || 0) + 1), color: COLORS[n % COLORS.length], gain: 1, mute: false, solo: false, clips: [clip] };
  await DB.putA(aid, { pcm: pcm.buffer, sr: rate });
  sessionAudio.add(aid);
  const b = new AudioBuffer({ length: f.length, numberOfChannels: 1, sampleRate: rate });
  b.getChannelData(0).set(f);
  bufs.set(aid, b); peaks.set(aid, calcPeaks([f], rate));
  snap();
  cur.tracks.push(t);
  V.sel = { t: t.id, c: clip.id };
  R.live = [];
  V.pos = R.from;
  await saveIdea();
  layout(); draw(); uiTransport();
  const hasOthers = cur.tracks.some((x) => x !== t && x.clips.length);
  toast(t.name + ' grabada', hasOthers ? 'Alinear con las demás' : 'Alinear al tempo', () => {
    V.sel = { t: t.id, c: clip.id };
    hasOthers ? alignToTracks(cur.tracks.filter((x) => x !== t).map((x) => x.id)) : alignToBeat();
  }, 6000);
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
  FS.later(i);
}
function overview(i) {
  const N = 40, d = i.dur || ideaDur(i), w = new Array(N).fill(0);
  if (!d) return w;
  for (const t of allClips(i)) {
    const p = peaks.get(t.audio); if (!p) continue;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * d, b = ((k + 1) / N) * d;
      const x = Math.max(a, t.offset), y = Math.min(b, clipEnd(t));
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
  cur = migrate(i);
  undoStack = []; $('#bUndo').disabled = true;
  sessionAudio.clear(); allClips(i).forEach((c) => sessionAudio.add(c.audio));
  V.sel = null; V.pos = 0; V.loop = false; V.loopR = null;
  if (push) history.pushState({ v: 'idea' }, '');
  $('#lib').hidden = true; $('#idea').hidden = false;
  $('#ideaTitle').value = i.title;
  setTab('pistas');
  fillNotes();
  layout(); draw(); uiTransport();
  await Promise.all([...new Set(allClips(i).map((c) => c.audio))].map((k) => loadAudio(k).catch(() => null)));
  if (cur === i) { draw(); }
}
async function leaveIdea() {
  if (R.on) await stopRec();
  stopPlay();
  releaseMic();
  if (cur) {
    await saveIdea();
    const used = new Set(allClips(cur).map((c) => c.audio));
    for (const k of sessionAudio) if (!used.has(k)) { DB.delA(k).catch(() => {}); bufs.delete(k); peaks.delete(k); }
    sessionAudio.clear();
  }
  // liberar el audio decodificado de la idea (lo que más RAM ocupa); se vuelve a cargar al abrirla
  bufs.clear(); peaks.clear(); levels.clear();
  for (const g of A.gains.values()) { g.disconnect(); g._p && g._p.disconnect(); }
  A.gains.clear();
  cur = null;
  $('#idea').hidden = true; $('#lib').hidden = false;
  renderLib();
}

// ───────────────────────── línea de tiempo (canvas)
const tl = $('#tl'), cv = $('#cv'), g0 = cv.getContext('2d');
const sc = document.createElement('canvas'), sg = sc.getContext('2d');   // capa fija fuera de pantalla
let g2 = sg;   // contexto donde dibujan drawLane/chip/drawRecLane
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
  dpr = Math.min(2, window.devicePixelRatio || 1);   // más de 2× no se nota y cuesta mucho dibujar
  W = Math.round(r.width); H = Math.round(r.height);
  const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
  if (cv.width !== pw || cv.height !== ph) { cv.width = sc.width = pw; cv.height = sc.height = ph; cv.style.width = W + 'px'; cv.style.height = H + 'px'; V.dirty = true; }
  const lanes = cur.tracks.length + (R.on ? 1 : 0);
  $('#space').style.width = Math.max(W, totalDur() * V.pps) + 'px';
  $('#space').style.height = Math.max(H, RULER + lanes * LANE + 70) + 'px';
}
function laneY(i) { return RULER + i * LANE - tl.scrollTop; }

// draw(): algo cambió → rehacer la capa fija y pintar. paint(): pintar reutilizando la capa fija si sirve.
function draw() { V.dirty = true; paint(); }
let staticKey = '';
function paint() {
  if (!cur || !W) return;
  const sx = tl.scrollLeft, key = sx + '|' + tl.scrollTop + '|' + V.pps + '|' + W + '|' + H + '|' + dpr;
  let changed = false;
  if (V.dirty || key !== staticKey) { renderStatic(); staticKey = key; V.dirty = false; changed = true; }
  // el lienzo solo se vuelve a pintar si cambió la capa fija o si se está grabando (la onda en vivo)
  if (changed || R.on || V.recWas) {
    const c = g0;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, cv.width, cv.height);
    c.drawImage(sc, 0, 0);
    if (R.on) {
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.save(); c.beginPath(); c.rect(0, RULER, W, H - RULER); c.clip();
      g2 = g0; drawRecLane(cur.tracks.length, sx, V.pps); g2 = sg;
      c.restore();
    }
    V.recWas = R.on;
  }
  overlays(sx);
}
// cabezal, destello del pulso y cuenta previa: elementos livianos que se mueven sin redibujar las ondas
const phEl = $('#ph'), flEl = $('#rflash'), cnEl = $('#cnum');
function overlays(sx = tl.scrollLeft) {
  const px = Math.round(posNow() * V.pps - sx);
  phEl.style.transform = `translateX(${px}px)`;
  phEl.classList.toggle('rec', !!R.on);
  phEl.style.visibility = px < -10 || px > W + 10 ? 'hidden' : 'visible';
  const b = V.beat;
  flEl.style.opacity = b && b.a > 0 ? (b.acc ? b.a * 0.4 : b.a * 0.16).toFixed(3) : '0';
  flEl.classList.toggle('acc', !!(b && b.acc));
  if (b && b.pre) { cnEl.textContent = b.k + 1; cnEl.style.opacity = (0.3 + b.a * 0.7).toFixed(3); cnEl.classList.toggle('acc', !!b.acc); }
  else if (cnEl.style.opacity !== '0') cnEl.style.opacity = '0';
}
function renderStatic() {
  const sx = tl.scrollLeft, pps = V.pps, c = sg;
  g2 = sg;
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
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }

function drawLane(t, i, sx, pps) {
  const c = g2, y = laneY(i);
  if (y > H || y + LANE < RULER) return;
  const on = audible(t), sl = selected();
  const laneSel = sl && sl.t === t;
  c.fillStyle = laneSel ? '#1b1d21' : '#131416'; c.fillRect(0, y, W, LANE - 2);
  const col = t.color, top = y + HEAD, hh = LANE - HEAD - 6;
  const mid = top + hh / 2, amp = (hh - 6) / 2;
  for (const k of t.clips) {
    const x0 = k.offset * pps - sx, w = clipLen(k) * pps;
    if (x0 > W || x0 + w < 0) continue;
    const sel = sl && sl.c === k;
    c.globalAlpha = on ? 1 : 0.35;
    c.fillStyle = col + (sel ? '4d' : '26');
    roundRect(c, x0, top, Math.max(2, w), hh, 6); c.fill();
    const p = peaks.get(k.audio);
    if (p) {
      c.fillStyle = col;
      const a = Math.max(0, Math.floor(x0)), b = Math.min(W, Math.ceil(x0 + w));
      for (let x = a; x < b; x++) {
        const ts = k.trimStart + (x - x0) / pps, te = ts + 1 / pps;
        let m = 0;
        for (let j = Math.floor(ts * PPS), je = Math.max(j + 1, Math.ceil(te * PPS)); j < je && j < p.length; j++) if (p[j] > m) m = p[j];
        const h = Math.max(1, Math.sqrt(m) * amp);
        c.fillRect(x, mid - h, 1, h * 2);
      }
    }
    c.globalAlpha = 1;
    if (sel) {
      c.strokeStyle = '#ecebe6'; c.lineWidth = 2; roundRect(c, x0, top, Math.max(2, w), hh, 6); c.stroke();
      c.fillStyle = '#ecebe6';
      roundRect(c, x0 - 3, mid - 14, 6, 28, 3); c.fill();
      roundRect(c, x0 + w - 3, mid - 14, 6, 28, 3); c.fill();
    }
  }
  // cabecera pegajosa
  c.font = '600 13px system-ui,sans-serif';
  c.fillStyle = col; c.beginPath(); c.arc(14, y + 12, 4, 0, 7); c.fill();
  c.fillStyle = on ? '#ecebe6' : '#8f949b';
  c.fillText(t.name + (t.gain !== 1 ? '  ' + Math.round(t.gain * 100) + '%' : '') + (t.pan ? '  ' + panTxt(t.pan) : ''), 24, y + 16.5);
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
      pulse(p);
      paint(); readout(p);
    } else {
      if (R.level > 0.002) setMeter(0);
      if (V.beat) { V.beat = null; paintBeats(); }
    }
  }
  requestAnimationFrame(frame);
}
// pulso visual del metrónomo: se calcula con la posición que se escucha, así queda a tiempo con la música
function pulse(p) {
  const on = st.visual && (metroActive() || inCountIn());
  if (!on) { if (V.beat) { V.beat = null; paintBeats(); } return; }
  const x = p / beatDur(), n = Math.floor(x + 1e-6), k = mod(n, cur.sig);
  V.beat = { k, a: Math.max(0, 1 - (x - n) * 2.2), acc: k === 0 && st.accent, pre: p < T.from && inCountIn() };
  paintBeats();
}
function buildBeats() {
  $('#beats').innerHTML = Array.from({ length: cur.sig }, (_, i) => `<i class="${i === 0 ? 'one' : ''}"></i>`).join('');
}
function paintBeats() {
  const dots = $('#beats').children, b = V.beat;
  for (let i = 0; i < dots.length; i++) {
    const lit = b && i === b.k ? b.a : 0, col = b && b.acc ? '255,69,58' : '236,235,230';
    dots[i].style.background = lit ? `rgba(${col},${0.25 + lit * 0.75})` : '';
    dots[i].style.transform = lit ? `scale(${1 + lit * 0.45})` : '';
  }
}
function readout(p = posNow()) {
  if (!cur) return;
  $('#tTime').textContent = (p < 0 ? '-' : '') + fmtT(Math.abs(p));
  if (p < 0) { $('#tBar').textContent = 'cuenta'; return; }
  const bd = barDur(), b = Math.floor(p / bd + 1e-6);
  $('#tBar').textContent = 'compás ' + (b + 1) + '.' + (Math.floor((p - b * bd) / beatDur() + 1e-6) + 1);
}

// gestos: toque, arrastre de fragmentos, pellizco, rueda
let pd = null, pinch = null;
function hitAt(x, y) {
  const t = Math.max(0, (x + tl.scrollLeft) / V.pps);
  if (y < RULER) return { kind: 'ruler', t };
  const i = Math.floor((y + tl.scrollTop - RULER) / LANE);
  const tr = cur.tracks[i];
  if (!tr) return { kind: 'empty', t };
  const ly = y + tl.scrollTop - RULER - i * LANE;
  if (ly < HEAD + 2) return { kind: 'head', t, tr, x };
  const edge = 22 / V.pps;
  const sl = selected();
  // el fragmento seleccionado tiene prioridad (y bordes más anchos para el dedo)
  if (sl && sl.t === tr && t >= sl.c.offset - edge && t <= clipEnd(sl.c) + edge) return { kind: 'clip', t, tr, c: sl.c };
  for (let k = tr.clips.length - 1; k >= 0; k--) { const c = tr.clips[k]; if (t >= c.offset && t <= clipEnd(c)) return { kind: 'clip', t, tr, c }; }
  return { kind: 'lane', t, tr };
}
function laneAt(y) { const i = Math.floor((y + tl.scrollTop - RULER) / LANE); return cur.tracks[i] || null; }
const local = (e) => { const r = tl.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

tl.addEventListener('pointerdown', (e) => {
  if (!cur) return;
  pd = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
  V.touching = true;
  if (R.on || pinch) return;
  const [x, y] = local(e), h = hitAt(x, y), sl = selected();
  if (h.kind === 'ruler') {
    const m = cur.markers.find((m) => m._hit && x >= m._hit[0] && x <= m._hit[1]);
    if (m) { V.drag = { mode: 'marker', m, t0: h.t, o: { t: m.t }, moved: false, x, y, id: e.pointerId }; try { tl.setPointerCapture(e.pointerId); } catch (er) {} }
    return;
  }
  if (h.kind === 'clip' && sl && sl.c === h.c) {
    const ex = Math.min(22, clipLen(h.c) * V.pps / 4) / V.pps;   // zona de agarre de los bordes
    const mode = Math.abs(h.t - h.c.offset) < ex ? 'trimL'
      : Math.abs(h.t - clipEnd(h.c)) < ex ? 'trimR'
      : (h.t < h.c.offset - 0.001 ? 'trimL' : h.t > clipEnd(h.c) + 0.001 ? 'trimR' : 'move');
    V.drag = { mode, c: h.c, tr: h.tr, t0: h.t, o: { offset: h.c.offset, trimStart: h.c.trimStart, trimEnd: h.c.trimEnd }, moved: false, x, y, id: e.pointerId };
    try { tl.setPointerCapture(e.pointerId); } catch (er) {}
  }
});
tl.addEventListener('pointermove', (e) => {
  if (pd && pd.id === e.pointerId && Math.hypot(e.clientX - pd.x, e.clientY - pd.y) > 8) pd.moved = true;
  const d = V.drag; if (!d || d.id !== e.pointerId || pinch) return;
  const [x, y] = local(e);
  if (!d.moved && Math.hypot(x - d.x, y - d.y) < 6) return;
  if (!d.moved) { snap(); d.moved = true; }
  d.lx = x; d.ly = y;
  dragTo(x, y);
});
function dragTo(x, y) {
  const d = V.drag, c = d.c, o = d.o;
  const dt = (x + tl.scrollLeft) / V.pps - d.t0;
  if (d.mode === 'marker') {
    let t = Math.max(0, o.t + dt);
    const sn = snapT(t); if (Math.abs(sn - t) * V.pps < 14) t = sn;
    d.m.t = Math.max(0, t);
    draw(); readout(d.m.t);
    return;
  }
  const oEnd = o.offset + (o.trimEnd - o.trimStart);
  if (d.mode === 'move') {
    let off = Math.max(0, o.offset + dt);
    const sn = snapT(off); if (Math.abs(sn - off) * V.pps < 14) off = sn;
    c.offset = Math.max(0, off);
    const tr = laneAt(y);
    if (tr && tr !== d.tr) {
      d.tr.clips.splice(d.tr.clips.indexOf(c), 1);
      tr.clips.push(c); d.tr = tr; V.sel = { t: tr.id, c: c.id };
    }
  } else if (d.mode === 'trimL') {
    let ns = clamp(o.offset + dt, o.offset - o.trimStart, oEnd - 0.05);
    const sn = snapT(ns); if (Math.abs(sn - ns) * V.pps < 14 && sn >= o.offset - o.trimStart && sn < oEnd - 0.05) ns = sn;
    ns = Math.max(0, ns);
    c.trimStart = o.trimStart + (ns - o.offset); c.offset = ns;
  } else {
    let ne = clamp(oEnd + dt, o.offset + 0.05, o.offset + (c.dur - o.trimStart));
    const sn = snapT(ne); if (Math.abs(sn - ne) * V.pps < 14 && sn > o.offset + 0.05 && sn <= o.offset + (c.dur - o.trimStart)) ne = sn;
    c.trimEnd = o.trimStart + (ne - o.offset);
  }
  draw();
  readout(d.mode === 'trimR' ? clipEnd(c) : c.offset);
}
// mientras se arrastra un fragmento, la línea de tiempo no se desplaza sola
tl.addEventListener('touchmove', (e) => { if (V.drag) e.preventDefault(); }, { passive: false });
// desplazamiento automático en los bordes durante el arrastre
setInterval(() => {
  const d = V.drag; if (!d || !d.moved || d.lx === undefined) return;
  const v = d.lx > W - 36 ? 8 : d.lx < 36 ? -8 : 0;
  if (v) { tl.scrollLeft = Math.max(0, tl.scrollLeft + v); dragTo(d.lx, d.ly); }
}, 30);
const endPtr = (e) => {
  V.touching = false;
  const d = V.drag;
  if (d && d.id === e.pointerId) {
    V.drag = null;
    if (d.moved && d.mode === 'marker') { saveSoon(); uiTransport(); toast(`“${d.m.label}” movido a ${fmtT(d.m.t)}`, 'Deshacer', undo); pd = null; return; }
    if (d.moved) {
      cur.tracks = cur.tracks.filter((t) => t.clips.length);   // una pista que quedó vacía desaparece
      saveSoon(); layout(); draw(); uiTransport();
      if (T.playing && !R.on) startPlay(posNow());
      pd = null; return;
    }
  }
  if (pd && pd.id === e.pointerId && !pd.moved && !pinch && Date.now() - pd.t < 600 && e.type === 'pointerup') onTap(e.clientX, e.clientY);
  pd = null;
};
tl.addEventListener('pointerup', endPtr); tl.addEventListener('pointercancel', endPtr);
tl.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    if (V.drag) { V.drag = null; if (undoStack.length) undo(); }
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
  const h = hitAt(x, y);
  if (h.kind === 'ruler') {
    const m = cur.markers.find((m) => m._hit && x >= m._hit[0] && x <= m._hit[1]);
    if (m) return markerSheet(m);
    return seek(h.t);
  }
  if (R.on) return;
  if (h.kind === 'head') {
    if (x > W - 46) { h.tr.solo = !h.tr.solo; A.syncGains(); saveSoon(); return draw(); }
    if (x > W - 88) { h.tr.mute = !h.tr.mute; A.syncGains(); saveSoon(); return draw(); }
    return trackSheet(h.tr);
  }
  if (h.kind === 'clip') {
    const was = selected();
    V.sel = { t: h.tr.id, c: h.c.id };
    if (!st.hinted) { st.hinted = true; saveSt(); toast('Arrastrá el fragmento para moverlo, o sus bordes para recortarlo', null, null, 4500); }
    uiTransport();
    if (was && was.c === h.c) seek(clamp(h.t, h.c.offset, clipEnd(h.c)));
    else seek(h.t);
    return;
  }
  if (V.sel) { V.sel = null; uiTransport(); }
  seek(h.t);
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
  if ($('#beats').children.length !== cur.sig) buildBeats();
  $('#beats').hidden = !(st.metroOn && st.visual);
  renderSecChips();
  readout();
  draw();
}
function renderSecChips() {
  const ms = cur.markers.slice().sort((a, b) => a.t - b.t);
  const sl = !R.on && selected();
  document.querySelector('.tools').classList.toggle('ed', !!sl);
  if (sl) {
    $('#secChips').innerHTML = `<button class="eb" data-ed="split"><svg class="i"><use href="#i-cut"/></svg>Dividir</button><button class="eb" data-ed="dup" aria-label="Duplicar fragmento"><svg class="i"><use href="#i-copy"/></svg></button><button class="eb" data-ed="del" aria-label="Borrar fragmento"><svg class="i"><use href="#i-trash"/></svg></button><button class="eb" data-ed="more" aria-label="Más opciones del fragmento"><svg class="i"><use href="#i-more"/></svg></button>`;
    requestAnimationFrame(() => { layout(); draw(); });
    return;
  }
  $('#secChips').innerHTML = (ms.length ? '' : '<span style="color:var(--mut);font-size:14px;padding-left:2px">Sin secciones todavía</span>') + ms.map((m) => `<button class="chip" data-m="${esc(m.id)}"><i style="background:${m.color}"></i>${esc(m.label)}</button>`).join('');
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
  snap(); cur.markers.push(m); saveSoon(); uiTransport();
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
$('#bUndo').onclick = undo;
let chipHold = 0;
$('#secChips').addEventListener('pointerdown', (e) => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  chipHold = setTimeout(() => { chipHold = -1; const m = cur.markers.find((x) => x.id === b.dataset.m); if (m) markerSheet(m); }, 550);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => $('#secChips').addEventListener(ev, () => { if (chipHold > 0) clearTimeout(chipHold); }));
$('#secChips').onclick = (e) => {
  if (chipHold === -1) { chipHold = 0; return; }
  const ed = e.target.closest('[data-ed]');
  if (ed) return ({ split: edSplit, dup: edDup, del: edDel, more: clipSheet })[ed.dataset.ed]();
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
  sheetAt = performance.now();
  $('#sheet').hidden = false;
  mount && mount($('#sheetCard'));
}
function closeSheet() { if (sheetOpen) history.back(); }
function hideSheet() { sheetOpen = false; $('#sheet').hidden = true; $('#sheetCard').innerHTML = ''; }
let sheetAt = 0;
// en el celular, el toque que abre la hoja genera después un "click" justo sobre el fondo: ignorarlo
$('#sheetBg').onclick = () => { if (performance.now() - sheetAt > 350) closeSheet(); };
window.addEventListener('popstate', () => {
  if (sheetOpen) { hideSheet(); return; }
  if (TU.on) { closeTuner(); return; }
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
    <div class="sec">Usar el metrónomo</div>${tog('mRec', st.metroRec, 'Al grabar')}${tog('mPlay', st.metroPlay, 'Al reproducir')}
    <div class="sec">Click que se escucha</div>${segB('cw', [['siempre', 'Siempre'], ['reproducir', 'Solo al reproducir'], ['nunca', 'Nunca']], st.clickWhen)}
    ${tog('mVis', st.visual, 'Pulso visual (luces del compás)')}
    <p class="hint">Si grabás sin auriculares, elegí “Solo al reproducir” o “Nunca”: mientras grabás no suena nada que se pueda colar en la toma, y seguís el tempo con las luces, la regla que destella y la cuenta grande.</p>
    <div class="sec">Cuenta antes de grabar</div>${segB('ci', [[0, 'Sin cuenta'], [1, '1 compás'], [2, '2 compases']], st.countIn)}
    <div class="sec">Sonido</div>${segB('snd', [['madera', 'Madera'], ['click', 'Click'], ['bip', 'Bip']], st.sound)}
    <div style="margin-top:8px">${tog('mAcc', st.accent, 'Acento en el primer tiempo')}</div>
    <div class="sec">Volumen del click</div><div class="rng"><input type="range" id="mVol" min="0" max="1" step="0.05" value="${st.metroVol}"><output id="mVolO">${Math.round(st.metroVol * 100)}%</output></div>`, (r) => {
    const setB = (v) => { cur.bpm = clamp(Math.round(v), 30, 300); r.querySelector('#mBpm').firstChild.textContent = cur.bpm; r.querySelector('#mRng').value = cur.bpm; $('#fBpm').value = cur.bpm; saveSoon(); uiTransport(); layout(); draw(); };
    r.querySelector('#mDn').onclick = () => setB(cur.bpm - 1);
    r.querySelector('#mUp').onclick = () => setB(cur.bpm + 1);
    r.querySelector('#mRng').oninput = (e) => setB(+e.target.value);
    r.querySelector('#mTap').onclick = () => {
      const n = performance.now(); taps = taps.filter((x) => n - x < 2500); taps.push(n);
      if (taps.length >= 2) setB(60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1)));
    };
    bindSeg(r, 'sig', (v) => { cur.sig = +v; $('#fSig').value = v; saveSoon(); buildBeats(); uiTransport(); });
    bindSeg(r, 'sub', (v) => { st.subdiv = +v; saveSt(); });
    bindSeg(r, 'snd', (v) => { st.sound = v; saveSt(); A.ensure(); A.click(A.ctx.currentTime + 0.05, 2); A.click(A.ctx.currentTime + 0.4, 1); });
    bindSeg(r, 'ci', (v) => { st.countIn = +v; saveSt(); });
    bindTog(r, 'mOn', (v) => { st.metroOn = v; saveSt(); uiTransport(); });
    bindTog(r, 'mAcc', (v) => { st.accent = v; saveSt(); });
    bindTog(r, 'mRec', (v) => { st.metroRec = v; saveSt(); });
    bindSeg(r, 'cw', (v) => { st.clickWhen = v; saveSt(); });
    bindTog(r, 'mVis', (v) => { st.visual = v; saveSt(); uiTransport(); });
    bindTog(r, 'mPlay', (v) => { st.metroPlay = v; saveSt(); });
    r.querySelector('#mVol').oninput = (e) => { st.metroVol = +e.target.value; r.querySelector('#mVolO').textContent = Math.round(st.metroVol * 100) + '%'; saveSt(); };
  });
}

// pista
// edición de fragmentos
function afterEdit() { saveSoon(); A.syncGains(); if (T.playing && !R.on) startPlay(posNow()); layout(); uiTransport(); }
function edSplit() {
  const sl = selected(); if (!sl) return;
  const c = sl.c, p = posNow();
  if (p <= c.offset + 0.02 || p >= clipEnd(c) - 0.02) return toast('Tocá el fragmento justo donde querés cortarlo y después Dividir');
  snap();
  const cut = c.trimStart + (p - c.offset);
  const n = { ...c, id: uid(), offset: p, trimStart: cut };
  c.trimEnd = cut;
  sl.t.clips.push(n);
  V.sel = { t: sl.t.id, c: n.id };
  afterEdit();
  toast('Cortado en ' + fmtT(p) + '. Arrastrá cada parte por separado');
}
function edDup() {
  const sl = selected(); if (!sl) return;
  snap();
  const n = { ...sl.c, id: uid(), offset: clipEnd(sl.c) };
  sl.t.clips.push(n);
  V.sel = { t: sl.t.id, c: n.id };
  V.pos = n.offset;
  afterEdit();
  const x = n.offset * V.pps; if (x > tl.scrollLeft + W - 60) tl.scrollLeft = x - W * 0.3;
}
function edDel() {
  const sl = selected(); if (!sl) return;
  snap();
  sl.t.clips.splice(sl.t.clips.indexOf(sl.c), 1);
  if (!sl.t.clips.length) cur.tracks.splice(cur.tracks.indexOf(sl.t), 1);
  V.sel = null;
  afterEdit();
  toast('Fragmento borrado', 'Deshacer', undo);
}

function clipSheet() {
  const sl = selected(); if (!sl) return;
  const { t, c } = sl;
  sheet(`<h2>Fragmento · ${esc(t.name)}</h2>
    <p class="hint" style="margin-top:-6px">Empieza en <b id="cOff">${fmtT(c.offset)}</b> · dura <b id="cLen">${fmtT(clipLen(c))}</b></p>
    <div class="sec">Alinear</div>
    <div class="btns"><button class="btn pri" id="cBeat">Al tempo</button><button class="btn pri" id="cWith">Con otra pista…</button></div>
    <div class="sec">Recortar con el cursor (${fmtT(posNow())})</div>
    <div class="btns"><button class="btn" id="cIn">Inicio aquí</button><button class="btn" id="cOut">Final aquí</button></div>
    <button class="btn wide" id="cFull" style="margin-top:8px">Recuperar la toma entera</button>
    <div class="sec">Mover</div>
    <div class="nud"><button data-n="-0.1">−100 ms</button><button data-n="-0.01">−10 ms</button><button data-n="0.01">+10 ms</button><button data-n="0.1">+100 ms</button></div>
    <div class="btns" style="margin-top:8px"><button class="btn" id="cToCur">Mover al cursor</button><button class="btn" id="cToBar">Ajustar a compás</button></div>
    <div style="margin-top:6px">${tog('cSnap', st.snap, 'Imán: encajar en los tiempos al arrastrar')}</div>
    <div class="list" style="margin-top:6px">
      <button id="cNew"><svg class="i"><use href="#i-plus"/></svg>Pasar a una pista nueva</button>
      <button id="cWav"><svg class="i"><use href="#i-down"/></svg>Exportar este fragmento (WAV)</button>
    </div>`, (r) => {
    let snapped = false;
    const pre = () => { if (!snapped) { snap(); snapped = true; } };
    const upd = () => { r.querySelector('#cOff').textContent = fmtT(c.offset); r.querySelector('#cLen').textContent = fmtT(clipLen(c)); afterEdit(); };
    r.querySelector('#cIn').onclick = () => {
      const p = posNow(); if (p <= c.offset + 0.02 || p >= clipEnd(c) - 0.05) return toast('Poné el cursor dentro del fragmento');
      pre(); c.trimStart += p - c.offset; c.offset = p; upd();
    };
    r.querySelector('#cOut').onclick = () => {
      const p = posNow(); if (p <= c.offset + 0.05 || p >= clipEnd(c) - 0.02) return toast('Poné el cursor dentro del fragmento');
      pre(); c.trimEnd = c.trimStart + (p - c.offset); upd();
    };
    r.querySelector('#cFull').onclick = () => { pre(); c.offset = Math.max(0, c.offset - c.trimStart); c.trimStart = 0; c.trimEnd = c.dur; upd(); };
    r.querySelector('.nud').onclick = (e) => { const b = e.target.closest('[data-n]'); if (!b) return; pre(); c.offset = Math.max(0, c.offset + +b.dataset.n); upd(); };
    r.querySelector('#cToCur').onclick = () => { pre(); c.offset = posNow(); upd(); };
    r.querySelector('#cToBar').onclick = () => { pre(); const bd = barDur(); c.offset = Math.max(0, Math.round(c.offset / bd) * bd); upd(); };
    bindTog(r, 'cSnap', (v) => { st.snap = v; saveSt(); });
    r.querySelector('#cBeat').onclick = () => { closeSheet(); alignToBeat(); };
    r.querySelector('#cWith').onclick = async () => { closeSheet(); await sleep(80); alignWithSheet(); };
    r.querySelector('#cNew').onclick = () => {
      snap();
      t.clips.splice(t.clips.indexOf(c), 1);
      const n = { id: uid(), name: t.name + ' · parte', color: COLORS[cur.tracks.length % COLORS.length], gain: t.gain, mute: false, solo: false, clips: [c] };
      if (!t.clips.length) cur.tracks.splice(cur.tracks.indexOf(t), 1, n);
      else cur.tracks.splice(cur.tracks.indexOf(t) + 1, 0, n);
      V.sel = { t: n.id, c: c.id };
      closeSheet(); afterEdit();
    };
    r.querySelector('#cWav').onclick = async () => { const b = await render([{ c, gain: 1 }], c.offset, clipEnd(c)); if (b) deliver(b, `${cur.title} - ${t.name} (fragmento).wav`); };
  });
}

// pista
function trackSheet(t) {
  sheet(`<h2>Pista</h2>
    <input class="txt" id="kName" value="${esc(t.name)}" aria-label="Nombre de la pista" autocomplete="off">
    <div class="sec">Volumen</div><div class="rng"><input type="range" id="kVol" min="0" max="1.5" step="0.01" value="${t.gain}"><output id="kVolO">${Math.round(t.gain * 100)}%</output></div>
    <div class="sec">Paneo</div><div class="rng"><input type="range" id="kPan" min="-1" max="1" step="0.02" value="${t.pan || 0}"><output id="kPanO">${panTxt(t.pan || 0)}</output></div>
    <div class="btns" style="margin-top:10px"><button class="btn${t.mute ? ' pri' : ''}" id="kMute">Silenciar</button><button class="btn${t.solo ? ' pri' : ''}" id="kSolo">Solo</button></div>
    <div class="sec">Color</div><div class="sw">${COLORS.map((c) => `<button data-c="${c}" style="background:${c}" class="${c === t.color ? 'on' : ''}" aria-label="Color"></button>`).join('')}</div>
    <p class="hint">${t.clips.length} ${t.clips.length === 1 ? 'fragmento' : 'fragmentos'}. Tocá uno en la línea de tiempo para moverlo, recortarlo o dividirlo.</p>
    <div class="list" style="margin-top:10px">
      <button id="kWav"><svg class="i"><use href="#i-down"/></svg>Exportar pista (WAV, desde el inicio)</button>
      <button id="kDup"><svg class="i"><use href="#i-copy"/></svg>Duplicar pista</button>
      <button id="kDel" class="dan"><svg class="i"><use href="#i-trash"/></svg> Borrar pista</button>
    </div>`, (r) => {
    r.querySelector('#kName').oninput = (e) => { t.name = e.target.value || 'Pista'; saveSoon(); draw(); };
    r.querySelector('#kVol').oninput = (e) => { t.gain = +e.target.value; r.querySelector('#kVolO').textContent = Math.round(t.gain * 100) + '%'; A.syncGains(); saveSoon(); draw(); };
    r.querySelector('#kPan').oninput = (e) => { let v = +e.target.value; if (Math.abs(v) < 0.05) v = 0; t.pan = v; r.querySelector('#kPanO').textContent = panTxt(v); A.syncGains(); saveSoon(); draw(); };
    r.querySelector('#kMute').onclick = (e) => { t.mute = !t.mute; e.target.classList.toggle('pri', t.mute); A.syncGains(); saveSoon(); draw(); };
    r.querySelector('#kSolo').onclick = (e) => { t.solo = !t.solo; e.target.classList.toggle('pri', t.solo); A.syncGains(); saveSoon(); draw(); };
    r.querySelector('.sw').onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; t.color = b.dataset.c; r.querySelectorAll('.sw button').forEach((x) => x.classList.toggle('on', x === b)); saveSoon(); draw(); };
    r.querySelector('#kWav').onclick = async () => { const b = await render(t.clips.map((c) => ({ c, gain: t.gain })), 0, trackEnd(t)); if (b) deliver(b, `${cur.title} - ${t.name}.wav`); };
    r.querySelector('#kDup').onclick = () => {
      snap();
      const n = JSON.parse(JSON.stringify(t));
      n.id = uid(); n.name = t.name + ' (copia)'; n.solo = false; n.color = COLORS[cur.tracks.length % COLORS.length];
      n.clips.forEach((c) => { c.id = uid(); });
      cur.tracks.splice(cur.tracks.indexOf(t) + 1, 0, n);
      closeSheet(); afterEdit();
    };
    armDelete(r.querySelector('#kDel'), () => {
      snap();
      cur.tracks.splice(cur.tracks.indexOf(t), 1);
      if (V.sel && V.sel.t === t.id) V.sel = null;
      closeSheet(); afterEdit();
      toast(`“${t.name}” borrada`, 'Deshacer', undo);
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
    </div><p class="hint">También podés arrastrar la etiqueta del marcador sobre la regla para moverlo.</p>`, (r) => {
    const set = (v) => { m.label = v.slice(0, 24) || 'Marca'; saveSoon(); uiTransport(); };
    r.querySelector('#xName').oninput = (e) => set(e.target.value);
    r.querySelector('#xPre').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; r.querySelector('#xName').value = b.textContent; r.querySelectorAll('#xPre button').forEach((x) => x.classList.toggle('on', x === b)); set(b.textContent); };
    r.querySelector('.sw').onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; m.color = b.dataset.c; r.querySelectorAll('.sw button').forEach((x) => x.classList.toggle('on', x === b)); saveSoon(); uiTransport(); };
    r.querySelector('#xGo').onclick = () => { closeSheet(); V.pos = m.t; tl.scrollLeft = Math.max(0, m.t * V.pps - 20); A.ensure(); startPlay(m.t); };
    r.querySelector('#xLoop').onclick = () => { const s = sectionAt(m.t); V.loopR = [s.a, s.b]; V.loop = true; V.pos = s.a; closeSheet(); A.ensure(); startPlay(s.a); toast('Repetir: ' + m.label); };
    r.querySelector('#xMove').onclick = () => { snap(); m.t = posNow(); saveSoon(); closeSheet(); uiTransport(); };
    r.querySelector('#xDel').onclick = () => { snap(); cur.markers = cur.markers.filter((x) => x !== m); V.loop = false; saveSoon(); closeSheet(); uiTransport(); toast(`Marcador “${m.label}” borrado`, 'Deshacer', undo); };
  });
}

// menú de idea
$('#bIdeaMenu').onclick = () => {
  sheet(`<h2>${esc(cur.title)}</h2><div class="list">
    <button id="iMix"><svg class="i"><use href="#i-down"/></svg>Exportar mezcla (WAV)</button>
    ${navigator.share ? '<button id="iShare"><svg class="i"><use href="#i-share"/></svg>Compartir mezcla</button>' : ''}
    <button id="iImp"><svg class="i"><use href="#i-down"/></svg>Importar audio (en el cursor)</button>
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
    r.querySelector('#iImp').onclick = async () => { closeSheet(); const f = await pickAudioFiles(); importToCurrent(f); };
    r.querySelector('#iTxt').onclick = async () => {
      const txt = [cur.title, `${cur.bpm} BPM · ${SIGS.find((s) => s[0] === cur.sig)[1]}${cur.key !== '—' ? ' · ' + cur.key : ''}`, '', cur.chords, '', cur.lyrics, cur.notes ? '\n' + cur.notes : ''].join('\n').trim();
      try { await navigator.clipboard.writeText(txt); toast('Copiado'); } catch (e) { toast('No se pudo copiar'); }
    };
    r.querySelector('#iDup').onclick = async () => {
      const src = cur, n = JSON.parse(JSON.stringify(src));
      n.id = uid(); n.title = src.title + ' (v2)'; n.created = Date.now();
      const map = new Map();
      for (const t of n.tracks) {
        t.id = uid();
        for (const c of t.clips) {
          c.id = uid();
          if (!map.has(c.audio)) { const k = uid(), a = await DB.getA(c.audio); if (a) await DB.putA(k, a); map.set(c.audio, k); }
          c.audio = map.get(c.audio);
        }
      }
      await saveIdea(n);
      closeSheet(); await sleep(60);
      history.back(); await sleep(60); await leaving;
      openIdea(n);
    };
    armDelete(r.querySelector('#iDel'), async () => {
      const i = cur;
      for (const k of new Set([...allClips(i).map((c) => c.audio), ...sessionAudio])) await DB.delA(k);
      sessionAudio.clear();
      await DB.del(i.id);
      clearTimeout(FS.timers.get(i.id)); await FS.deleteIdea(i);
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
  const autoSync = Math.round(autoLag() * 1000);
  const syncV = () => st.syncMs ?? autoSync;
  sheet(`<h2>Ajustes</h2>
    <div class="sec">Carpeta en el teléfono</div>
    <div id="sFolder">${folderHtml()}</div>
    <p class="hint">Cada idea se guarda en su propia subcarpeta, con las tomas en WAV (se pueden abrir con cualquier app) y un archivo idea.json con pistas, marcadores, letra y notas. Si borrás los datos del navegador o reinstalás, elegís la misma carpeta y se recupera todo. En Android, creá una carpeta nueva (por ejemplo Música/Maqueta): no deja usar la raíz ni Descargas directamente.</p>
    <div class="sec">Modo de audio</div>${segB('am', [['estable', 'Estable (recomendado)'], ['baja', 'Baja latencia']], st.audioMode)}
    <p class="hint">Estable le da más margen al audio para que no haya cortes ni trabas con muchas pistas; el retraso extra se compensa solo al grabar y en el cursor. Baja latencia responde más rápido pero se puede cortar en teléfonos más lentos. Al cambiarlo, cerrá y volvé a abrir la app, y calibrá de nuevo.</p>
    <div class="sec">Micrófono</div>
    <div id="sMic"><p class="hint" style="margin-top:0">Buscando micrófonos…</p></div>
    <p class="hint">“Del teléfono” evita el micrófono de los auriculares Bluetooth: grabás con el del celular y seguís escuchando por los auriculares. Si Android no ofrece elegir, mirá la ayuda de abajo.</p>
    <details class="hint"><summary style="cursor:pointer;color:var(--ink);min-height:36px;display:flex;align-items:center">Si igual graba con el auricular</summary>
    <p>En Android: Ajustes → Bluetooth → tocá el engranaje (o la ⓘ) al lado de tus auriculares → desactivá <b>Llamadas telefónicas</b> (o “Audio de llamadas”) y dejá activado <b>Audio multimedia</b>. Así el auricular no ofrece su micrófono, Android usa el del celular, y además el sonido se escucha con mejor calidad. Para atender llamadas con los auriculares, volvé a activarlo.</p></details>
    <div class="sec">Calidad de grabación</div>${segB('q', [['alta', 'Alta (48 kHz)'], ['estandar', 'Estándar (24 kHz)']], st.quality)}
    <p class="hint">Estándar ocupa la mitad y alcanza para voz y bocetos. Alta conviene para instrumentos.</p>
    <div class="sec">Compensación de latencia al grabar</div>
    <div class="rng"><input type="range" id="sLat" min="0" max="400" step="1" value="${st.latencyMs ?? auto}"><output id="sLatO">${st.latencyMs ?? auto} ms</output></div>
    <button class="btn wide pri" id="sCal" style="margin-top:8px">Calibrar automáticamente</button>
    <p class="hint" id="sCalO" style="margin-top:6px">Suenan 10 clicks y la app mide cuánto tardan en volver por el micrófono. Hacelo en silencio, con el volumen alto y con lo que uses para escuchar: con auriculares, poné uno pegado al micrófono del celular.</p>
    <button class="btn wide" id="sAuto" style="margin-top:6px">${st.latencyMs == null ? 'Automática (' + auto + ' ms)' : 'Volver a automática (' + auto + ' ms)'}</button>
    <p class="hint">Corre cada toma nueva hacia atrás para que quede a tiempo con las anteriores. Si las capas te quedan atrasadas, subí el valor; si quedan adelantadas, bajalo. Con auriculares Bluetooth suele hacer falta 150–300 ms.</p>
    <div class="sec">Sincronía del cursor con el sonido</div>
    <div class="rng"><input type="range" id="sSync" min="0" max="500" step="1" value="${syncV()}"><output id="sSyncO">${syncV()} ms</output></div>
    <div class="btns" style="margin-top:6px"><button class="btn" id="sSyncAuto">Auto (${autoSync} ms)</button><button class="btn pri" id="sTest">Probar</button></div>
    <div id="sFlash" hidden style="display:flex;align-items:center;gap:14px;margin-top:10px"><i id="sDot" style="width:44px;height:44px;border-radius:50%;background:var(--panel2);flex:none;display:block"></i><span class="hint" style="margin:0">Mové la barra hasta que el círculo se encienda justo cuando escuchás el click.</span></div>
    <p class="hint">Si el cursor llega antes que el golpe que escuchás, subí el valor. Con auriculares Bluetooth suele estar entre 150 y 300 ms; conviene probarlo con los mismos auriculares con los que tocás.</p>
    <p class="hint">Espacio del navegador: ${esc(est)} ${pers ? 'Protegido: el navegador no lo borrará solo.' : ''}</p>`, (r) => {
    bindSeg(r, 'q', (v) => { st.quality = v; saveSt(); });
    bindSeg(r, 'am', (v) => {
      if (v === st.audioMode) return;
      st.audioMode = v; st.latencyMs = null; saveSt();
      toast('Cerrá y abrí la app para aplicarlo, y después calibrá la latencia', null, null, 6000);
    });
    fillMics(r);
    r.querySelector('#sFolder').onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.id === 'fPick' || b.id === 'fChange') await folderAction('pick');
      else if (b.id === 'fReconn') await folderAction();
      else if (b.id === 'fSyncNow') { await FS.syncAll(); toast('Todo guardado en la carpeta'); }
      else if (b.id === 'fForget') { if (b.classList.contains('arm')) { await FS.forget(); toast('La carpeta ya no se usa. Los archivos siguen ahí.'); } else { b.classList.add('arm'); b.textContent = 'Tocá de nuevo para confirmar'; } }
      uiSync();
    };
    r.querySelector('#sLat').oninput = (e) => { st.latencyMs = +e.target.value; r.querySelector('#sLatO').textContent = st.latencyMs + ' ms'; r.querySelector('#sAuto').textContent = 'Volver a automática (' + auto + ' ms)'; saveSt(); };
    r.querySelector('#sCal').onclick = async (e) => {
      const btn = e.target, out = r.querySelector('#sCalO');
      if (btn.disabled) return; btn.disabled = true;
      try {
        const res = await calibrateLatency((m) => { btn.textContent = m; });
        if (!res) out.textContent = 'No se escucharon bien los clicks. Subí el volumen, acercá el parlante o el auricular al micrófono y probá de nuevo.';
        else if (res.dev > 0.012) out.textContent = `Las mediciones variaron mucho (±${Math.round(res.dev * 1000)} ms). Probá en un lugar más silencioso.`;
        else {
          st.latencyMs = Math.round(res.lat * 1000); saveSt();
          r.querySelector('#sLat').value = st.latencyMs; r.querySelector('#sLatO').textContent = st.latencyMs + ' ms';
          r.querySelector('#sAuto').textContent = 'Volver a automática (' + auto + ' ms)';
          out.textContent = `Listo: ${st.latencyMs} ms (±${Math.max(1, Math.round(res.dev * 1000))} ms, ${res.n}/10 clicks). Las tomas nuevas se corrigen solas con este valor.`;
        }
      } catch (er) { out.textContent = 'No se pudo usar el micrófono.'; }
      btn.disabled = false; btn.textContent = 'Calibrar automáticamente';
      if (!cur) releaseMic();
    };
    r.querySelector('#sSync').oninput = (e) => { st.syncMs = +e.target.value; r.querySelector('#sSyncO').textContent = st.syncMs + ' ms'; saveSt(); };
    r.querySelector('#sSyncAuto').onclick = (e) => { st.syncMs = null; saveSt(); r.querySelector('#sSync').value = autoSync; r.querySelector('#sSyncO').textContent = autoSync + ' ms'; };
    // prueba: clicks cada 0,6 s y un círculo que se enciende cuando el click debería estar sonando
    r.querySelector('#sTest').onclick = (e) => {
      const btn = e.target, dot = r.querySelector('#sDot');
      if (btn.dataset.on) { delete btn.dataset.on; btn.textContent = 'Probar'; r.querySelector('#sFlash').hidden = true; return; }
      btn.dataset.on = '1'; btn.textContent = 'Detener'; r.querySelector('#sFlash').hidden = false;
      const c = A.ensure(), clicks = [];
      let next = c.currentTime + 0.3;
      const loop = () => {
        if (!btn.dataset.on || !document.contains(btn)) return;
        while (next < c.currentTime + 0.25) { A.click(next, 2); clicks.push(next); next += 0.6; }
        const heard = c.currentTime - outLag();
        const lit = clicks.some((t) => heard >= t && heard < t + 0.09);
        dot.style.background = lit ? 'var(--ink)' : 'var(--panel2)';
        while (clicks.length && clicks[0] < heard - 1) clicks.shift();
        requestAnimationFrame(loop);
      };
      loop();
    };
    r.querySelector('#sAuto').onclick = (e) => { st.latencyMs = null; saveSt(); r.querySelector('#sLat').value = auto; r.querySelector('#sLatO').textContent = auto + ' ms'; e.target.textContent = 'Automática (' + auto + ' ms)'; };
  });
};

// ───────────────────────── exportar
async function mixdown() {
  return render(cur.tracks.filter(audible).flatMap((t) => t.clips.map((c) => ({ c, gain: t.gain * levelOf(c.audio), pan: t.pan || 0 }))), 0, ideaDur(), true);
}
async function render(items, start, end, normalize = false) {
  if (end - start < 0.05 || !items.length) { toast('No hay audio para exportar'); return null; }
  await Promise.all(items.map((x) => loadAudio(x.c.audio)));
  const sr = 48000;
  const oc = new OfflineAudioContext(2, Math.ceil((end - start) * sr) + 1, sr);
  for (const { c, gain, pan } of items) {
    const b = bufs.get(c.audio); if (!b) continue;
    const s = oc.createBufferSource(), g = oc.createGain();
    s.buffer = b; g.gain.value = gain; s.connect(g);
    if (pan) { const pn = oc.createStereoPanner(); pn.pan.value = pan; g.connect(pn); pn.connect(oc.destination); } else g.connect(oc.destination);
    s.start(Math.max(0, c.offset - start), c.trimStart, clipLen(c));
  }
  const out = await oc.startRendering();
  const L = out.getChannelData(0), Rr = out.getChannelData(1);
  let pk = 0; for (let i = 0; i < L.length; i++) pk = Math.max(pk, Math.abs(L[i]));
  if (pk > 0.98 || (normalize && pk > 0)) { const k = 0.98 / pk; for (let i = 0; i < L.length; i++) { L[i] *= k; Rr[i] *= k; } }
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
$('#bImport').onclick = async () => { const f = await pickAudioFiles(); importAsNewIdea(f); };

async function fillMics(r) {
  const box = r.querySelector('#sMic'); if (!box) return;
  let mics = await listMics();
  if (mics.length && !mics.some((d) => d.label)) {   // sin permiso todavía: pedirlo para ver los nombres
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach((t) => t.stop()); mics = await listMics(); } catch (e) {}
  }
  const named = mics.filter((d) => d.label && d.deviceId !== 'default' && d.deviceId !== 'communications');
  const opts = [['auto', 'Del teléfono'], ['sistema', 'El que elija Android'], ...named.map((d) => [d.label, d.label])];
  const inUse = micInUse();
  box.innerHTML = `<div class="seg" data-seg="mic">${opts.map(([v, l]) => `<button data-v="${esc(v)}" class="${v === st.mic ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>
    <p class="hint">${named.length <= 1 ? 'Android solo muestra un micrófono a Chrome en este momento.' : named.length + ' micrófonos disponibles.'}${inUse ? ' Ahora se usa: <b>' + esc(inUse) + '</b>.' : ''}</p>`;
  bindSeg(box, 'mic', async (v) => {
    st.mic = v; saveSt(); R.warned = false;
    if (R.on) return toast('Se aplica en la próxima grabación');
    const wasOpen = !!(R.stream && R.stream.active);
    releaseMic();
    if (wasOpen || cur) { try { await ensureMic(); } catch (e) {} }
    fillMics(r);
  });
}

// ───────────────────────── importar audio
const AUDIO_ACCEPT = 'audio/*,.wav,.mp3,.ogg,.oga,.opus,.m4a,.aac,.flac,.webm,.3gp,.amr';
function pickAudioFiles() {
  return new Promise((res) => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = AUDIO_ACCEPT; inp.multiple = true;
    inp.onchange = () => res([...inp.files]);
    inp.click();
  });
}
const baseName = (n) => String(n || 'Audio').replace(/\.[a-z0-9]{1,5}$/i, '').trim() || 'Audio';
async function decodeFile(f) {
  const c = A.ensure();
  const ab = await f.arrayBuffer();
  try { return await c.decodeAudioData(ab.slice(0)); }
  catch (e) { if (/\.wav$/i.test(f.name) || ab.byteLength > 12) { try { const w = parseWav(ab); return pcmToBuffer(w); } catch (e2) {} } throw e; }
}
function pcmToBuffer(w) {
  const pcm = new Int16Array(w.pcm), ch = w.ch || 1, n = Math.floor(pcm.length / ch);
  const b = new AudioBuffer({ length: Math.max(1, n), numberOfChannels: ch, sampleRate: w.sr });
  for (let c = 0; c < ch; c++) { const f = b.getChannelData(c); for (let i = 0; i < n; i++) f[i] = pcm[i * ch + c] / 32768; }
  return b;
}
// agrega cada archivo como una pista nueva de "idea", empezando en "at"
async function importInto(idea, files, at) {
  let ok = 0;
  for (const f of files) {
    let buf;
    try { buf = await decodeFile(f); } catch (e) { toast(`No pude leer “${f.name}”: formato no soportado`); continue; }
    let ch = Math.min(2, buf.numberOfChannels);
    const L = buf.getChannelData(0), Rc = ch > 1 ? buf.getChannelData(1) : null;
    if (Rc) { let same = true; for (let i = 0; i < L.length; i += 97) if (Math.abs(L[i] - Rc[i]) > 1e-4) { same = false; break; } if (same) ch = 1; }
    const n = buf.length, pcm = new Int16Array(n * ch);
    for (let i = 0; i < n; i++) {
      pcm[i * ch] = clamp(Math.round(L[i] * 32767), -32768, 32767);
      if (ch === 2) pcm[i * 2 + 1] = clamp(Math.round(Rc[i] * 32767), -32768, 32767);
    }
    const aid = uid(), sr = buf.sampleRate, dur = n / sr;
    await DB.putA(aid, { pcm: pcm.buffer, sr, ch });
    const ab = new AudioBuffer({ length: Math.max(1, n), numberOfChannels: ch, sampleRate: sr });
    ab.copyToChannel(L, 0); if (ch === 2) ab.copyToChannel(Rc, 1);
    bufs.set(aid, ab); peaks.set(aid, calcPeaks(ch === 2 ? [L, Rc] : [L], sr));
    if (idea === cur) { sessionAudio.add(aid); snap(); }
    const t = { id: uid(), name: baseName(f.name).slice(0, 40), color: COLORS[idea.tracks.length % COLORS.length], gain: 1, pan: 0, mute: false, solo: false,
      clips: [{ id: uid(), audio: aid, offset: Math.max(0, at), trimStart: 0, trimEnd: dur, dur, sr }] };
    idea.tracks.push(t);
    if (idea === cur) V.sel = { t: t.id, c: t.clips[0].id };
    ok++;
  }
  if (ok) await saveIdea(idea);
  return ok;
}
const bpmFromName = (n) => { const m = /(\d{2,3})\s*-?\s*bpm/i.exec(n || ''); const v = m && +m[1]; return v >= 30 && v <= 300 ? v : null; };
async function importToCurrent(files) {
  if (!files.length) return;
  if (R.on) return toast('Terminá de grabar primero');
  toast('Importando…');
  const at = cur.tracks.length ? posNow() : 0;
  if (!cur.tracks.length) { const b = bpmFromName(files[0].name); if (b) cur.bpm = b; }
  const n = await importInto(cur, files, at);
  if (n) {
    A.syncGains(); if (T.playing) startPlay(posNow());
    layout(); uiTransport();
    toast(n === 1 ? `Importado en ${fmtT(at)}: arrastralo para ubicarlo` : `${n} audios importados en ${fmtT(at)}`);
  }
}
async function importAsNewIdea(files) {
  if (!files.length) return;
  A.ensure();
  const i = newIdea();
  i.title = baseName(files[0].name).slice(0, 60);
  const b = bpmFromName(files[0].name); if (b) i.bpm = b;
  toast('Importando…');
  const n = await importInto(i, files, 0);
  if (!n) return;
  await openIdea(i);
  toast(n === 1 ? 'Audio importado como idea nueva' : `${n} audios importados como idea nueva`);
}
// lo que llega desde "Compartir" de Android (lo guarda sw.js)
function openShareDb() {
  return new Promise((res, rej) => { const r = indexedDB.open('maqueta-compartir', 1); r.onupgradeneeded = () => r.result.createObjectStore('files', { autoIncrement: true }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function takeShared() {
  if (!/[?&]compartido/.test(location.search)) return;
  history.replaceState(null, '', location.pathname);
  try {
    const db = await openShareDb();
    const items = await new Promise((res) => { const q = db.transaction('files').objectStore('files').getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => res([]); });
    await new Promise((res) => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').clear(); t.oncomplete = res; t.onerror = res; });
    db.close();
    const files = items.map((x) => new File([x.blob], x.name || 'Audio compartido', { type: x.type || x.blob.type }));
    if (files.length) await importAsNewIdea(files);
  } catch (e) { toast('No pude abrir el audio compartido'); }
}

// ───────────────────────── mezclador
function panTxt(v) { v = Math.round((v || 0) * 100); return v === 0 ? 'C' : (v < 0 ? 'I ' : 'D ') + Math.abs(v); }
const volTxt = (g) => Math.round(g * 100) + '%';
function mixSheet() {
  if (!cur.tracks.length) return toast('Todavía no hay pistas');
  sheet(`<h2>Mezcla</h2>
    ${cur.tracks.map((t) => `<div class="mx" data-t="${esc(t.id)}">
      <div class="mxh"><i style="background:${t.color}"></i><b>${esc(t.name)}</b>
        <button class="mxb${t.mute ? ' on m' : ''}" data-a="m" aria-label="Silenciar">M</button><button class="mxb${t.solo ? ' on s' : ''}" data-a="s" aria-label="Solo">S</button></div>
      <div class="rng"><span class="lb">Vol</span><input type="range" data-a="v" min="0" max="1.5" step="0.01" value="${t.gain}" aria-label="Volumen ${esc(t.name)}"><output data-r="v">${volTxt(t.gain)}</output></div>
      <div class="rng"><span class="lb">Pan</span><input type="range" data-a="p" min="-1" max="1" step="0.02" value="${t.pan || 0}" aria-label="Paneo ${esc(t.name)}"><output data-r="p">${panTxt(t.pan)}</output></div>
    </div>`).join('')}
    <p class="hint">Tocá el número para volver a 100% o al centro. La mezcla exportada sale en estéreo con estos ajustes.</p>`, (r) => {
    let snapped = false;
    const pre = () => { if (!snapped) { snap(); snapped = true; } };
    const trk = (el) => cur.tracks.find((t) => t.id === el.closest('[data-t]').dataset.t);
    const apply = () => { A.syncGains(); saveSoon(); draw(); };
    r.oninput = (e) => {
      const a = e.target.dataset.a; if (!a) return;
      const t = trk(e.target); pre();
      if (a === 'v') { t.gain = +e.target.value; e.target.nextElementSibling.textContent = volTxt(t.gain); }
      if (a === 'p') { let v = +e.target.value; if (Math.abs(v) < 0.05) v = 0; t.pan = v; e.target.nextElementSibling.textContent = panTxt(v); }
      apply();
    };
    r.onclick = (e) => {
      const b = e.target.closest('[data-a="m"],[data-a="s"],[data-r]'); if (!b) return;
      const t = trk(b); pre();
      if (b.dataset.a === 'm') { t.mute = !t.mute; b.classList.toggle('on', t.mute); b.classList.toggle('m', t.mute); }
      else if (b.dataset.a === 's') { t.solo = !t.solo; b.classList.toggle('on', t.solo); b.classList.toggle('s', t.solo); }
      else if (b.dataset.r === 'v') { t.gain = 1; b.previousElementSibling.value = 1; b.textContent = volTxt(1); }
      else if (b.dataset.r === 'p') { t.pan = 0; b.previousElementSibling.value = 0; b.textContent = 'C'; }
      apply();
    };
  });
}
$('#bMix').onclick = () => mixSheet();

// ───────────────────────── análisis de ataques (para alinear)
const HOP = 0.002;   // 2 ms
// energía en dB por cuadros de 2 ms de un tramo de audio
function energyDb(data, sr, a, b) {
  const hop = Math.max(1, Math.round(sr * HOP)), n = Math.max(0, Math.floor((b - a) / hop)), out = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let e = 0; const s0 = a + k * hop;
    for (let i = 0; i < hop; i++) { const v = data[s0 + i] || 0; e += v * v; }
    out[k] = 10 * Math.log10(e / hop + 1e-12);
  }
  return out;
}
// primer ataque claro de un tramo (en segundos desde "a"), o null
function firstOnset(data, sr, a, b) {
  const E = energyDb(data, sr, a, b); if (E.length < 10) return null;
  const sorted = Array.from(E).sort((x, y) => x - y);
  const floor = sorted[Math.floor(sorted.length * 0.2)], peak = sorted[sorted.length - 1];
  if (peak - floor < 12) return null;
  const thr = Math.max(floor + 12, peak - 30);
  let k = 0; while (k < E.length && E[k] < thr) k++;
  if (k >= E.length) return null;
  // afinar a la muestra: primer valor que supera el 25% del pico de los 20 ms siguientes
  const hop = Math.round(sr * HOP), s0 = Math.max(a, a + (k - 1) * hop), s1 = Math.min(b, s0 + Math.round(sr * 0.02));
  let pk = 0; for (let i = s0; i < s1; i++) pk = Math.max(pk, Math.abs(data[i]));
  let i = s0; while (i < s1 && Math.abs(data[i]) < pk * 0.25) i++;
  return (i - a) / sr;
}
// curva de "fuerza de ataque" de un conjunto de fragmentos sobre la línea de tiempo [t0, t1)
function onsetCurve(items, t0, t1) {
  const n = Math.max(1, Math.round((t1 - t0) / HOP)), lin = new Float32Array(n);
  for (const c of items) {
    const b = bufs.get(c.audio); if (!b) continue;
    const d = b.getChannelData(0), sr = b.sampleRate;
    const x0 = Math.max(t0, c.offset), x1 = Math.min(t1, clipEnd(c)); if (x1 <= x0) continue;
    const a = Math.floor((c.trimStart + x0 - c.offset) * sr), E = energyDb(d, sr, a, a + Math.floor((x1 - x0) * sr));
    const k0 = Math.round((x0 - t0) / HOP);
    for (let k = 0; k < E.length && k0 + k < n; k++) lin[k0 + k] += Math.pow(10, E[k] / 10);
  }
  const out = new Float32Array(n);
  let prev = 10 * Math.log10(lin[0] + 1e-12);
  for (let k = 1; k < n; k++) { const v = 10 * Math.log10(lin[k] + 1e-12); out[k] = Math.max(0, v - prev); prev = v; }
  return out;
}

async function alignToBeat() {
  const sl = selected(); if (!sl) return;
  const c = sl.c, b = await loadAudio(c.audio); if (!b) return;
  const sr = b.sampleRate, a = Math.floor(c.trimStart * sr), e = Math.floor(c.trimEnd * sr);
  const on = firstOnset(b.getChannelData(0), sr, a, e);
  if (on == null) return toast('No encontré un golpe claro en esta toma');
  const at = c.offset + on, bt = beatDur(), target = Math.round(at / bt) * bt, shift = target - at;
  if (Math.abs(shift) < 0.0015) return toast('Ya está a tiempo');
  snap();
  let off = c.offset + shift;
  if (off < 0) { c.trimStart += -off; off = 0; }
  c.offset = off;
  afterEdit();
  const bd = barDur(), bar = Math.floor(target / bd + 1e-6) + 1, beat = Math.round((target - (bar - 1) * bd) / bt) + 1;
  toast(`Corrida ${shift > 0 ? '+' : '−'}${Math.round(Math.abs(shift) * 1000)} ms: el primer golpe cae en ${bar}.${beat}`, 'Deshacer', undo, 5000);
}

async function alignToTracks(refIds) {
  const sl = selected(); if (!sl) return;
  const c = sl.c, L = 0.5;
  const refs = cur.tracks.filter((t) => refIds.includes(t.id)).flatMap((t) => t.clips).filter((x) => x !== c);
  if (!refs.length) return toast('No hay otra pista con qué comparar');
  await Promise.all([c, ...refs].map((x) => loadAudio(x.audio)));
  const t0 = Math.max(0, c.offset - L), t1 = clipEnd(c) + L;
  const S = onsetCurve([c], t0, t1), Rf = onsetCurve(refs, t0, t1);
  const maxLag = Math.round(L / HOP), corr = new Float32Array(2 * maxLag + 1);
  for (let l = -maxLag; l <= maxLag; l++) {
    let s = 0;
    for (let i = Math.max(0, -l); i < S.length && i + l < Rf.length; i++) if (S[i]) s += S[i] * Rf[i + l];
    corr[l + maxLag] = s;
  }
  let bi = 0; for (let i = 1; i < corr.length; i++) if (corr[i] > corr[bi]) bi = i;
  let mean = 0; for (const v of corr) mean += v; mean /= corr.length;
  if (!(corr[bi] > 0) || corr[bi] < mean * 1.6) return toast('No encontré coincidencias claras entre las pistas');
  let lag = bi - maxLag;
  if (bi > 0 && bi < corr.length - 1) { const y0 = corr[bi - 1], y1 = corr[bi], y2 = corr[bi + 1], d = y0 - 2 * y1 + y2; if (d < 0) lag += 0.5 * (y0 - y2) / d; }
  const shift = lag * HOP;
  if (Math.abs(shift) < 0.0015) return toast('Ya coincide con la otra pista');
  snap();
  let off = c.offset + shift;
  if (off < 0) { c.trimStart += -off; off = 0; }
  c.offset = off;
  afterEdit();
  toast(`Corrida ${shift > 0 ? '+' : '−'}${Math.round(Math.abs(shift) * 1000)} ms para coincidir`, 'Deshacer', undo, 5000);
}
function alignWithSheet() {
  const sl = selected(); if (!sl) return;
  const others = cur.tracks.filter((t) => t !== sl.t && t.clips.length);
  if (!others.length) return toast('Grabá otra pista primero');
  sheet(`<h2>Alinear con…</h2><div class="list">
    ${others.length > 1 ? `<button data-r="all"><svg class="i"><use href="#i-copy"/></svg>Todas las demás pistas</button>` : ''}
    ${others.map((t) => `<button data-r="${esc(t.id)}"><i style="width:12px;height:12px;border-radius:50%;background:${t.color};display:block;margin:0 6px"></i>${esc(t.name)}</button>`).join('')}
    </div><p class="hint">Compara dónde están los golpes de esta toma con los de la otra pista y la corre hasta que coincidan (hasta medio segundo para cada lado).</p>`, (r) => {
    r.querySelector('.list').onclick = (e) => {
      const b = e.target.closest('[data-r]'); if (!b) return;
      closeSheet();
      alignToTracks(b.dataset.r === 'all' ? others.map((t) => t.id) : [b.dataset.r]);
    };
  });
}

// ───────────────────────── calibración de latencia (clicks por el parlante → micrófono)
function measureLatency(f, sr, fStart, times, win = 0.55) {
  const out = [];
  for (const tc of times) {
    const i0 = Math.round((tc - fStart) * sr), i1 = Math.min(f.length, i0 + Math.round(win * sr));
    if (i0 < 0 || i1 <= i0) continue;
    let nz = 0, nn = 0; for (let i = Math.max(0, i0 - Math.round(0.08 * sr)); i < i0; i++) { nz += f[i] * f[i]; nn++; }
    const noise = Math.sqrt(nz / Math.max(1, nn));
    let pk = 0; for (let i = i0; i < i1; i++) pk = Math.max(pk, Math.abs(f[i]));
    const thr = Math.max(noise * 8, pk * 0.3, 0.01);
    if (pk < thr) continue;
    let i = i0; while (i < i1 && Math.abs(f[i]) < thr) i++;
    if (i < i1) out.push((i - i0) / sr);
  }
  if (out.length < Math.ceil(times.length * 0.6)) return null;
  const s = out.slice().sort((a, b) => a - b), med = s[s.length >> 1];
  const dev = s.map((v) => Math.abs(v - med)).sort((a, b) => a - b)[s.length >> 1];
  return { lat: med, dev, n: out.length };
}
async function calibrateLatency(onStatus) {
  if (R.on) return null;
  if (T.playing) stopPlay();
  const c = A.ensure();
  await ensureMic();
  R.calBuf = []; R.calMode = true;
  R.node.port.postMessage({ on: true });
  const N = 10, gap = 0.6, t0 = c.currentTime + 0.5, times = [];
  for (let k = 0; k < N; k++) {
    const t = t0 + k * gap, s = c.createBufferSource(), g = c.createGain();
    s.buffer = A.noise; g.gain.value = 1; s.connect(g); g.connect(c.destination); s.start(t);
    times.push(t);
  }
  for (let k = 0; k <= N; k++) { onStatus && onStatus(`Midiendo… ${Math.min(N, k)}/${N}`); await sleep(gap * 1000); }
  await sleep(500);
  const done = new Promise((r) => { R.endWait = r; setTimeout(r, 600); });
  R.node.port.postMessage({ on: false });
  await done;
  R.calMode = false;
  const ch = R.calBuf; R.calBuf = [];
  if (!ch.length) return null;
  const sr = c.sampleRate, start = ch[0].t;
  let total = 0; for (const x of ch) total = Math.max(total, Math.round((x.t - start) * sr) + x.d.length);
  const f = new Float32Array(total);
  for (const x of ch) f.set(x.d, Math.round((x.t - start) * sr));
  return measureLatency(f, sr, start, times);
}

// ───────────────────────── volumen de escucha
function volSheet() {
  const pct = () => Math.round(st.playVol * 100) + '%';
  sheet(`<h2>Volumen de escucha</h2>
    <div class="rng"><input type="range" id="vVol" min="1" max="4" step="0.05" value="${st.playVol}" aria-label="Volumen de escucha"><output id="vVolO">${pct()}</output></div>
    <div class="seg" style="margin-top:10px">${[[1, 'Normal'], [2, '×2'], [3, '×3'], [4, 'Máximo']].map(([v, l]) => `<button data-v="${v}" class="${st.playVol === v ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div style="margin-top:10px">${tog('vLev', st.level, 'Nivelar tomas bajas automáticamente')}</div>
    <p class="hint">Solo cambia lo que escuchás: las grabaciones quedan intactas, con su calidad original. Un limitador evita que suene saturado aunque subas mucho. “Nivelar” sube cada toma floja hasta un nivel parejo, y también se aplica al exportar la mezcla (que además sale normalizada). Acordate de subir también el volumen multimedia del teléfono.</p>`, (r) => {
    const set = (v) => { st.playVol = clamp(+v, 1, 4); saveSt(); r.querySelector('#vVol').value = st.playVol; r.querySelector('#vVolO').textContent = pct(); if (A.boost) A.boost.gain.setTargetAtTime(st.playVol, A.ctx.currentTime, 0.02); uiVol(); };
    r.querySelector('#vVol').oninput = (e) => { set(e.target.value); r.querySelectorAll('.seg button').forEach((b) => b.classList.remove('on')); };
    r.querySelector('.seg').onclick = (e) => { const b = e.target.closest('[data-v]'); if (!b) return; r.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b)); set(b.dataset.v); };
    bindTog(r, 'vLev', (v) => { st.level = v; saveSt(); levels.clear(); if (T.playing && !R.on) startPlay(posNow()); });
  });
}
function uiVol() { const b = $('#bVol'); if (b) b.querySelector('small').textContent = '×' + (Math.round(st.playVol * 10) / 10); }
$('#bVol').onclick = volSheet;

// ───────────────────────── afinador
const NOTE_S = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
const NOTE_B = ['Do', 'Reb', 'Re', 'Mib', 'Mi', 'Fa', 'Solb', 'Sol', 'Lab', 'La', 'Sib', 'Si'];
const PRESETS = {
  std: { n: 'Guitarra', s: [40, 45, 50, 55, 59, 64] },
  dropd: { n: 'Drop D', s: [38, 45, 50, 55, 59, 64] },
  half: { n: 'Medio tono abajo', s: [39, 44, 49, 54, 58, 63], flat: true },
  bass: { n: 'Bajo', s: [28, 33, 38, 43] },
  chrom: { n: 'Cromático', s: [] },
};
const TU = { on: false, an: null, buf: null, hist: [], disp: 0, cents: 0, f: 0, midi: null, heard: null, lastGood: 0, lastAn: 0, phase: 0, lock: null, good: 0, done: new Set(), t: 0, state: 'idle' };
const midiF = (m) => st.a4 * Math.pow(2, (m - 69) / 12);
const noteName = (m, flat) => (flat ? NOTE_B : NOTE_S)[mod(Math.round(m), 12)];
const octave = (m) => Math.floor(Math.round(m) / 12) - 1;

async function openTuner() {
  if (R.on) return toast('Terminá de grabar antes de afinar');
  if (T.playing) stopPlay();
  A.ensure();
  try { await ensureMic(); } catch (e) { return toast('No se pudo usar el micrófono. Revisá el permiso del navegador.'); }
  TU.an = A.ctx.createAnalyser(); TU.an.fftSize = 4096;
  TU.buf = new Float32Array(TU.an.fftSize);
  R.src.connect(TU.an);
  TU.on = true; TU.hist = []; TU.state = 'idle'; TU.lastGood = 0; TU.done.clear(); TU.lock = null;
  history.pushState({ v: 'tuner' }, '');
  $('#tuner').hidden = false;
  renderTunerUi(); sizeTuner(); wake(true);
  requestAnimationFrame(tunerFrame);
}
function closeTuner() {
  TU.on = false;
  try { TU.an && TU.an.disconnect(); R.src && R.src.disconnect(TU.an); } catch (e) {}
  TU.an = null;
  $('#tuner').hidden = true;
  if (!cur) releaseMic();
  wake(false);
}
function renderTunerUi() {
  const pr = PRESETS[st.tunePreset] || PRESETS.std;
  $('#aVal').textContent = 'La ' + st.a4;
  $('#tuPresets').innerHTML = Object.entries(PRESETS).map(([k, v]) => `<button class="chip${k === st.tunePreset ? ' on' : ''}" data-p="${k}">${v.n}</button>`).join('');
  const n = pr.s.length;
  $('#tuStrings').innerHTML = pr.s.map((m, i) => `<button data-m="${m}" class="${TU.lock === m ? 'lock' : ''}${TU.done.has(m) ? ' ok' : ''}"><small>${n - i}ª</small>${noteName(m, pr.flat)}</button>`).join('');
  $('#tuStrings').hidden = !n;
}
$('#tuPresets').onclick = (e) => { const b = e.target.closest('[data-p]'); if (!b) return; st.tunePreset = b.dataset.p; saveSt(); TU.lock = null; TU.hist = []; TU.done.clear(); renderTunerUi(); };
$('#tuStrings').onclick = (e) => { const b = e.target.closest('[data-m]'); if (!b) return; const m = +b.dataset.m; TU.lock = TU.lock === m ? null : m; TU.hist = []; renderTunerUi(); };
$('#aDn').onclick = () => { st.a4 = Math.max(415, st.a4 - 1); saveSt(); renderTunerUi(); };
$('#aUp').onclick = () => { st.a4 = Math.min(466, st.a4 + 1); saveSt(); renderTunerUi(); };
$('#tuBack').onclick = () => history.back();
$('#bTune').onclick = openTuner;
$('#bTune2').onclick = openTuner;

const tcv = $('#tuCv'), tg = tcv.getContext('2d');
let TW = 0, TH = 0;
function sizeTuner() {
  const r = tcv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  TW = r.width; TH = r.height; tcv.width = TW * d; tcv.height = TH * d; tg.setTransform(d, 0, 0, d, 0, 0);
}
window.addEventListener('resize', () => { if (TU.on) sizeTuner(); });

function analyzeTuner(now) {
  const pr = PRESETS[st.tunePreset] || PRESETS.std;
  const lo = pr.s.length ? midiF(Math.min(...pr.s)) * 0.72 : 30;
  const hi = pr.s.length ? midiF(Math.max(...pr.s)) * 2.3 : 1700;
  TU.an.getFloatTimeDomainData(TU.buf);
  const r = Pitch.detect(TU.buf, A.ctx.sampleRate, TU.lock != null ? Math.min(lo, midiF(TU.lock) * 0.72) : lo, hi);
  if (!r || r.silent || !r.f || r.conf < 0.88) {
    if (now - TU.lastGood > 1400) { TU.state = 'idle'; TU.hist = []; }
    return;
  }
  // si cambia de nota de golpe, empezar de cero (respuesta rápida); si no, mediana de las últimas lecturas
  if (TU.hist.length && Math.abs(1200 * Math.log2(r.f / TU.hist[TU.hist.length - 1])) > 60) TU.hist = [];
  TU.hist.push(r.f); if (TU.hist.length > 5) TU.hist.shift();
  const sorted = TU.hist.slice().sort((a, b) => a - b), f = sorted[sorted.length >> 1];
  const heard = 69 + 12 * Math.log2(f / st.a4);
  let target;
  if (TU.lock != null) target = TU.lock;
  else if (pr.s.length) target = pr.s.reduce((b, m) => (Math.abs(m - heard) < Math.abs(b - heard) ? m : b), pr.s[0]);
  else target = Math.round(heard);
  const firstOfNote = TU.state !== 'live' || TU.midi !== target;
  TU.f = f; TU.heard = heard; TU.midi = target;
  TU.cents = 1200 * Math.log2(f / midiF(target));
  if (firstOfNote) TU.disp = clamp(TU.cents, -60, 60);
  TU.state = 'live'; TU.lastGood = now;
}

function tunerFrame(now) {
  if (!TU.on) return;
  const dt = Math.min(0.1, (now - (TU.t || now)) / 1000); TU.t = now;
  if (now - TU.lastAn > 45) { TU.lastAn = now; analyzeTuner(now); }
  const pr = PRESETS[st.tunePreset] || PRESETS.std;
  const live = TU.state === 'live', c = TU.cents, ac = Math.abs(c);
  TU.disp += (clamp(live ? c : 0, -60, 60) - TU.disp) * Math.min(1, dt * 9);
  const good = live && ac < 2;
  if (good) { TU.good += dt; if (TU.good > 0.7 && TU.midi != null && pr.s.includes(TU.midi) && !TU.done.has(TU.midi)) { TU.done.add(TU.midi); renderTunerUi(); } } else TU.good = 0;
  const col = !live ? '#8f949b' : good ? '#7bdcb5' : ac < 8 ? '#f5c84c' : c < 0 ? '#6ea8ff' : '#ff8a65';
  const main = $('#tuner .tu-main');
  main.style.setProperty('--tc', col);
  main.classList.toggle('good', good);
  if (live) {
    $('#tuNote').textContent = noteName(TU.midi, pr.flat);
    $('#tuOct').textContent = octave(TU.midi);
    $('#tuCents').textContent = (Math.abs(c) < 0.05 ? '' : c > 0 ? '+' : '−') + Math.abs(c).toFixed(1) + ' ¢';
    $('#tuHz').textContent = TU.f.toFixed(2) + ' Hz';
    const strIdx = pr.s.indexOf(TU.midi);
    const strTxt = strIdx >= 0 ? `${pr.s.length - strIdx}ª cuerda · ` : '';
    const off = Math.round(TU.heard) !== TU.midi ? `suena ${noteName(TU.heard, pr.flat)}${octave(TU.heard)} · ` : '';
    $('#tuSub').textContent = good ? strTxt + '¡Afinada!' : strTxt + off + (c < 0 ? 'subí (está baja)' : 'bajá (está alta)') + ` · objetivo ${midiF(TU.midi).toFixed(2)} Hz`;
  } else {
    $('#tuSub').textContent = 'Tocá una cuerda';
    $('#tuCents').textContent = '— ¢'; $('#tuHz').textContent = '— Hz';
    if (!TU.lastGood) { $('#tuNote').textContent = '—'; $('#tuOct').textContent = ''; }
  }
  document.querySelectorAll('#tuStrings button').forEach((b) => b.classList.toggle('on', live && +b.dataset.m === TU.midi));
  // estrobo: las rayas se desplazan a una velocidad proporcional a la desafinación
  if (live) TU.phase += clamp(c, -60, 60) * 5 * dt;
  drawTuner(col, live, good);
  requestAnimationFrame(tunerFrame);
}

function drawTuner(col, live, good) {
  const g = tg, W = TW, H = TH; if (!W) return;
  g.clearRect(0, 0, W, H);
  const pad = 18, cx = W / 2, sc = (W - pad * 2) / 100;      // px por cent en ±50
  const X = (ct) => cx + clamp(ct, -50, 50) * sc;
  const top = 10, scaleH = 96;
  // zona afinada (±2 ¢)
  g.fillStyle = good ? '#7bdcb533' : '#7bdcb514';
  g.fillRect(X(-2), top, X(2) - X(-2), scaleH);
  // marcas: cada cent cerca del centro, cada 5 más afuera
  g.textAlign = 'center'; g.font = '12px system-ui,sans-serif';
  for (let k = -50; k <= 50; k++) {
    const near = Math.abs(k) <= 10;
    if (!near && k % 5) continue;
    const x = Math.round(X(k)) + 0.5, major = k % 10 === 0;
    const h = k === 0 ? scaleH : major ? 30 : k % 5 === 0 ? 20 : 11;
    g.fillStyle = k === 0 ? '#ecebe6' : major ? '#6b7078' : '#3a3e45';
    g.fillRect(x - (k === 0 ? 1 : 0.5), top + scaleH - h, k === 0 ? 2 : 1, h);
    if (major && k !== 0 && W > 300) { g.fillStyle = '#6b7078'; g.fillText((k > 0 ? '+' : '') + k, x, top + scaleH - h - 6); }
  }
  g.fillStyle = '#8f949b'; g.textAlign = 'left'; g.fillText('♭ bajo', pad, top + 12); g.textAlign = 'right'; g.fillText('alto ♯', W - pad, top + 12);
  // aguja
  if (live || Math.abs(TU.disp) > 0.5) {
    const x = X(TU.disp);
    g.save(); g.shadowColor = col; g.shadowBlur = good ? 22 : 10;
    g.fillStyle = col; roundRect(g, x - 2.5, top - 2, 5, scaleH + 6, 2.5); g.fill();
    g.beginPath(); g.arc(x, top + scaleH + 6, 7, 0, 7); g.fill();
    g.restore();
    if (Math.abs(TU.cents) > 50 && live) { g.fillStyle = col; g.font = '700 20px system-ui,sans-serif'; g.textAlign = TU.cents < 0 ? 'left' : 'right'; g.fillText(TU.cents < 0 ? '◀' : '▶', TU.cents < 0 ? pad - 14 : W - pad + 14, top + scaleH / 2 + 7); }
  }
  // franja estroboscópica
  const sy = top + scaleH + 26, sh = H - sy - 4;
  if (sh > 16) {
    g.save(); roundRect(g, pad, sy, W - pad * 2, sh, 10); g.clip();
    g.fillStyle = '#16181b'; g.fillRect(pad, sy, W - pad * 2, sh);
    const per = 28, off = mod(TU.phase, per);
    g.fillStyle = live ? col : '#30343a'; g.globalAlpha = live ? (good ? 0.95 : 0.7) : 0.6;
    for (let x = pad - per + off; x < W - pad + per; x += per) {
      g.beginPath(); g.moveTo(x, sy); g.lineTo(x + per / 2, sy); g.lineTo(x + per / 2 - sh * 0.35, sy + sh); g.lineTo(x - sh * 0.35, sy + sh); g.fill();
    }
    g.restore();
  }
}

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
  try { await DB.open(); ideas = (await DB.all()).map(migrate); await FS.init(); }
  catch (e) { toast('Este navegador no permite guardar datos.'); }
  renderLib(); uiSync(); uiVol();
  takeShared();
  requestAnimationFrame(frame);
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.__maqueta = { st, V, T, R, get cur() { return cur; }, ideas: () => ideas, posNow, undo: () => undo(), sel: () => selected(), FS, renderLib, TU, A, levelOf, measureLatency, firstOnset, onsetCurve, alignToBeat, alignToTracks, bufs };
})();
}
