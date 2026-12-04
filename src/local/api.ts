/**
 * Führt die App-API vollständig im Browser aus. Anfragen an /api/* verlassen
 * den Tab nie: Sie werden hier abgefangen und gegen die verschlüsselte lokale
 * Datenbank beantwortet.
 */
import { handleApi } from "../../worker/api";
import { openLocalDatabase, type LocalD1 } from "./database";
import { localObjects } from "./objects";
import { VaultLockedError, isUnlocked } from "./vault";

/** Die übernommene API trennt Daten je Konto. Im Browser gibt es genau ein lokales Konto. */
export const LOCAL_ACCOUNT = "lokales-konto@protokollpilot.invalid";
const API_PATH = /\/api\/(profile|protocols|attachments|decisions)$/;

let database: LocalD1 | null = null;

export async function startLocalBackend() {
  database = await openLocalDatabase();
}

export async function flushLocalBackend() {
  await database?.flush();
}

export function stopLocalBackend() {
  database = null;
}

export function isApiUrl(url: URL) {
  return url.origin === location.origin && API_PATH.test(url.pathname);
}

export async function localApi(request: Request): Promise<Response> {
  if (!database || !isUnlocked()) return Response.json({ error: "Der Tresor ist gesperrt. Bitte erneut entsperren." }, { status: 423 });
  const headers = new Headers(request.headers);
  headers.set("oai-authenticated-user-email", LOCAL_ACCOUNT);
  headers.delete("oai-authenticated-user-full-name");
  const init: RequestInit = { method: request.method, headers };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.arrayBuffer();
  // Einheitlich unter dem Pfad der App adressieren, damit Anlagen-Links im
  // Bereich des Service Workers liegen (wichtig beim Betrieb in einem Unterordner).
  const original = new URL(request.url);
  const name = original.pathname.match(API_PATH)![1];
  const url = new URL(`${import.meta.env.BASE_URL}api/${name}${original.search}`, location.href);
  try {
    return await handleApi(new Request(url, init), { DB: database, BUCKET: localObjects });
  } catch (error) {
    if (error instanceof VaultLockedError) return Response.json({ error: error.message }, { status: 423 });
    throw error;
  }
}

let installed = false;

/** Leitet fetch()-Aufrufe der App an die lokale API um. */
export function installFetchBridge() {
  if (installed) return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (isApiUrl(new URL(request.url))) return localApi(request);
    return original(request);
  };
  // Bilder, PDF-Ansichten und Links auf Anlagen lädt der Browser selbst.
  // Der Service Worker fragt dafür bei diesem Tab nach.
  navigator.serviceWorker?.addEventListener("message", async (event) => {
    const data = event.data;
    const port = event.ports[0];
    if (data?.type !== "protokollpilot-api" || !port) return;
    if (!database || !isUnlocked()) return; // gesperrte Tabs antworten nicht
    try {
      const response = await localApi(new Request(data.url, { method: data.method, headers: data.headers, body: data.body ?? undefined }));
      const body = await response.arrayBuffer();
      port.postMessage({ status: response.status, headers: [...response.headers], body }, [body]);
    } catch {
      port.postMessage({ status: 500, headers: [["content-type", "application/json"]], body: null });
    }
  });
}

export async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return false;
  const base = import.meta.env.BASE_URL;
  await navigator.serviceWorker.register(`${base}sw.js`, { scope: base });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    // Erster Aufruf: Seite einmal neu laden, damit der Service Worker sie kontrolliert.
    if (!sessionStorage.getItem("protokollpilot-sw-reload")) {
      sessionStorage.setItem("protokollpilot-sw-reload", "1");
      location.reload();
      return false;
    }
  }
  sessionStorage.removeItem("protokollpilot-sw-reload");
  return true;
}
