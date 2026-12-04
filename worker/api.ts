/**
 * Protokoll-, Profil- und Anlagen-API. Früher lief dieser Code als Cloudflare
 * Worker; jetzt wird er im Browser ausgeführt (siehe src/local/api.ts).
 * Die Logik ist unverändert übernommen, damit Besitzerprüfung, Revisionen,
 * Papierkorb und Löschmarker exakt so arbeiten wie bisher.
 */
import { protocolsApi } from "./protocol-service";
import { decisionsApi } from "./decision-service";

import type { D1Database, R2Bucket } from "./types";
export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
}

const MAX_ATTACHMENT_SIZE = 15 * 1024 * 1024;
const allowedAttachmentTypes = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/plain",
  "application/rtf",
  "text/rtf",
]);
const allowedAttachmentExtensions = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "txt",
  "rtf",
]);
const attachmentTypeByExtension: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
  rtf: "application/rtf",
};

async function ownerPrefix(email: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(email.toLocaleLowerCase()),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function validResourceId(value: string | null) {
  return Boolean(value && /^[a-z0-9-]{8,80}$/i.test(value));
}

async function attachmentKey(
  email: string,
  sessionId: string,
  topId: string,
  attachmentId: string,
) {
  return `attachments/${await ownerPrefix(email)}/${sessionId}/${topId}/${attachmentId}`;
}

export async function deleteAttachmentPrefix(bucket: R2Bucket, prefix: string) {
  let cursor: string | undefined;
  do {
    const listed = await bucket.list({ prefix, cursor });
    if (listed.objects.length)
      await bucket.delete(listed.objects.map((object: { key: string }) => object.key));
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });

function accountEmail(request: Request) {
  return request.headers.get("oai-authenticated-user-email")?.trim() || null;
}

async function profileApi(request: Request, env: Env) {
  const email = accountEmail(request);
  if (!email) return json({ error: "Nicht angemeldet" }, 401);
  if (request.method === "GET") {
    // Datensparsamkeit: Das Geburtsdatum wird nicht mehr erhoben; früher gespeicherte Werte werden gelöscht.
    // Die Spalte bleibt (NOT NULL im Schema) und enthält nur noch einen leeren Text.
    await env.DB.prepare("UPDATE profiles SET birth_date = '' WHERE email = ? AND birth_date <> ''").bind(email).run();
    const profile = await env.DB.prepare(
      "SELECT email, first_name AS firstName, last_name AS lastName, employer, committee FROM profiles WHERE email = ? LIMIT 1",
    )
      .bind(email)
      .first();
    return json({
      profile: profile ?? null,
      account: {
        email,
        fullName: request.headers.get("oai-authenticated-user-full-name"),
      },
    });
  }
  if (request.method === "POST") {
    const body = (await request.json()) as Record<string, string>;
    const firstName = body.firstName?.trim(),
      lastName = body.lastName?.trim(),
      employer = body.employer?.trim(),
      committee = body.committee?.trim();
    if (!firstName || !lastName || !employer || !committee)
      return json(
        { error: "Alle Pflichtfelder müssen ausgefüllt werden." },
        400,
      );
    await env.DB.prepare(
      "INSERT INTO profiles (email, first_name, last_name, birth_date, employer, committee) VALUES (?, ?, ?, '', ?, ?) ON CONFLICT(email) DO UPDATE SET first_name=excluded.first_name, last_name=excluded.last_name, birth_date='', employer=excluded.employer, committee=excluded.committee, updated_at=CURRENT_TIMESTAMP",
    )
      .bind(email, firstName, lastName, employer, committee)
      .run();
    return json({
      profile: { email, firstName, lastName, employer, committee },
    });
  }
  return json({ error: "Methode nicht erlaubt" }, 405);
}


async function attachmentsApi(request: Request, env: Env) {
  const email = accountEmail(request);
  if (!email) return json({ error: "Nicht angemeldet" }, 401);
  const url = new URL(request.url);
  const sessionId = url.searchParams.get("sessionId");
  const topId = url.searchParams.get("topId");
  const attachmentId = url.searchParams.get("id");
  if (!validResourceId(sessionId) || !validResourceId(topId))
    return json({ error: "Ungültige Zuordnung" }, 400);
  if (await env.DB.prepare("SELECT id FROM protocol_deletions WHERE id = ?").bind(sessionId).first())
    return json({error:"Dieses Protokoll liegt im Papierkorb oder wurde endgültig gelöscht."},410);

  if (request.method === "POST") {
    const encodedName = request.headers.get("x-file-name") || "Anlage";
    if (await env.DB.prepare("SELECT id FROM protocol_deletions WHERE id = ?").bind(sessionId).first())
      return json({error:"Dieses Protokoll wurde gelöscht."}, 410);
    let name = "Anlage";
    try {
      name = decodeURIComponent(encodedName).trim().slice(0, 180) || "Anlage";
    } catch {
      name = "Anlage";
    }
    const type = (request.headers.get("content-type") || "").split(";")[0];
    const extension = name.split(".").pop()?.toLocaleLowerCase() || "";
    const canonicalType = allowedAttachmentExtensions.has(extension)
      ? attachmentTypeByExtension[extension]
      : "";
    const safeType =
      canonicalType &&
      (allowedAttachmentTypes.has(type) || type === "application/octet-stream")
        ? canonicalType
        : "";
    if (!safeType)
      return json({ error: "Dieser Dateityp wird nicht unterstützt." }, 415);
    const declaredSize = Number(request.headers.get("content-length") || 0);
    if (declaredSize > MAX_ATTACHMENT_SIZE)
      return json({ error: "Die Datei darf höchstens 15 MB groß sein." }, 413);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_ATTACHMENT_SIZE)
      return json({ error: "Die Datei ist leer oder größer als 15 MB." }, 413);
    const id = crypto.randomUUID();
    const key = await attachmentKey(email, sessionId!, topId!, id);
    await env.BUCKET.put(key, bytes, {
      httpMetadata: { contentType: safeType },
      customMetadata: { name, type: safeType },
    });
    if (await env.DB.prepare("SELECT id FROM protocol_deletions WHERE id = ?").bind(sessionId).first()) {
      await env.DB.prepare("UPDATE protocol_deletions SET cleanup_pending = 1 WHERE id = ? AND NOT EXISTS (SELECT 1 FROM protocols WHERE id = ?)").bind(sessionId,sessionId).run();
      await env.BUCKET.delete(key);
      return json({error:"Dieses Protokoll wurde während des Uploads gelöscht."}, 410);
    }
    const attachmentUrl = new URL("./attachments", request.url);
    attachmentUrl.searchParams.set("sessionId", sessionId!);
    attachmentUrl.searchParams.set("topId", topId!);
    attachmentUrl.searchParams.set("id", id);
    return json({
      attachment: {
        id,
        name,
        type: safeType,
        size: bytes.byteLength,
        url: attachmentUrl.toString(),
      },
    });
  }

  if (!validResourceId(attachmentId))
    return json({ error: "Anlagen-ID fehlt" }, 400);
  const key = await attachmentKey(email, sessionId!, topId!, attachmentId!);

  if (request.method === "GET") {
    const object = await env.BUCKET.get(key);
    if (await env.DB.prepare("SELECT id FROM protocol_deletions WHERE id = ?").bind(sessionId).first())
      return json({error:"Dieses Protokoll wurde gelöscht."}, 410);
    if (!object) return json({ error: "Anlage nicht gefunden" }, 404);
    const name = object.customMetadata?.name || "Anlage";
    const type =
      object.customMetadata?.type ||
      object.httpMetadata?.contentType ||
      "application/octet-stream";
    const disposition =
      type.startsWith("image/") || type === "application/pdf"
        ? "inline"
        : "attachment";
    return new Response(object.body, {
      headers: {
        "content-type": type,
        "content-length": String(object.size),
        "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  if (request.method === "DELETE") {
    const object = await env.BUCKET.head(key);
    if (!object) return json({ error: "Anlage nicht gefunden" }, 404);
    await env.BUCKET.delete(key);
    return json({ deleted: true, id: attachmentId });
  }

  return json({ error: "Methode nicht erlaubt" }, 405);
}

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.endsWith("/api/profile")) return profileApi(request, env);
  if (url.pathname.endsWith("/api/protocols")) return protocolsApi(request, env);
  if (url.pathname.endsWith("/api/decisions")) return decisionsApi(request, env);
  if (url.pathname.endsWith("/api/attachments")) return attachmentsApi(request, env);
  return json({ error: "Nicht gefunden" }, 404);
}
