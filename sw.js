// Cache de la app para que funcione sin conexión. Subí VERSION cuando cambies archivos.
const VERSION = 'maqueta-v10';
const FILES = ['./', './index.html', './app.js', './rec-worklet.js', './tuner.js', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './icon-maskable-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// "Compartir → Maqueta" desde otra app (ej. ritmOS): guardar los audios y abrir la app para importarlos
function shareDb() {
  return new Promise((res, rej) => { const q = indexedDB.open('maqueta-compartir', 1); q.onupgradeneeded = () => q.result.createObjectStore('files', { autoIncrement: true }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
async function receiveShare(req) {
  try {
    const fd = await req.formData();
    const files = fd.getAll('audio').filter((f) => f && f.size);
    const db = await shareDb();
    await new Promise((res, rej) => {
      const t = db.transaction('files', 'readwrite'), s = t.objectStore('files');
      for (const f of files) s.add({ name: f.name, type: f.type, blob: f });
      t.oncomplete = res; t.onerror = () => rej(t.error);
    });
    db.close();
  } catch (e) {}
  return Response.redirect(new URL('./?compartido=1', self.registration.scope).href, 303);
}
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method === 'POST' && new URL(r.url).pathname.endsWith('/share')) { e.respondWith(receiveShare(r)); return; }
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(caches.match(r, { ignoreSearch: true }).then((hit) => hit || fetch(r).catch(() => r.mode === 'navigate' ? caches.match('./index.html') : Response.error())));
});
