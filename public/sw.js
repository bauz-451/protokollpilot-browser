/*
 * ProtokollPilot Service Worker.
 * Er speichert nichts und sendet nichts ins Netz. Er beantwortet nur
 * Anfragen an ./api/*, die der Browser selbst stellt (z. B. <img> einer
 * Anlage), indem er den geöffneten und entsperrten Tab fragt.
 */
const API = /\/api\/(profile|protocols|attachments)$/;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

function askClient(client, payload) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => reject(new Error("timeout")), 10000);
    channel.port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
    client.postMessage(payload, [channel.port2]);
  });
}

async function forward(request) {
  const body = request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer();
  const payload = { type: "protokollpilot-api", url: request.url, method: request.method, headers: [...request.headers], body };
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: false });
  if (!clients.length) return new Response(JSON.stringify({ error: "Die App ist nicht geöffnet." }), { status: 423, headers: { "content-type": "application/json" } });
  try {
    // Nur der Tab mit entsperrtem Tresor antwortet; andere Fenster schweigen.
    const answer = await Promise.any(clients.map((client) => askClient(client, payload)));
    return new Response(answer.body, { status: answer.status, headers: answer.headers });
  } catch {
    return new Response(JSON.stringify({ error: "Der Tresor ist gesperrt oder die App ist nicht geöffnet." }), { status: 423, headers: { "content-type": "application/json" } });
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && API.test(url.pathname)) event.respondWith(forward(event.request));
});
