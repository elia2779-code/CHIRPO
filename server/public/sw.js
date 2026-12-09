// Service worker mínimo: permite instalar la app en el celular.
// No guarda copias de la app (para que nunca se mezcle una versión vieja con una nueva);
// solo muestra un aviso si no hay conexión.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // Borra las copias que guardaban las versiones anteriores
    for (const key of await caches.keys()) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f97316;color:#fff;font-family:system-ui;text-align:center">' +
    '<div><h2 style="font-weight:500">Sin conexión</h2><p>Revisa tu internet y vuelve a intentar.</p>' +
    '<button onclick="location.reload()" style="background:#fff;color:#c2410c;border:0;border-radius:24px;padding:12px 28px;font-size:16px">Reintentar</button></div>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
  )));
});
