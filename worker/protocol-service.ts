import type { D1Database, R2Bucket } from "./types";
type Storage = { DB: D1Database; BUCKET: R2Bucket };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const validDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const record = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
// Prüfliste nach § 34 BetrVG (siehe app/formalities.ts); fehlt sie, ist das ein älteres Protokoll.
const validFormalities = (f: unknown) => f === undefined || (record(f) && ["signedChair", "signedMember", "attendanceList", "remoteParticipants", "remoteConfirmations", "externalParticipants", "extractHandedOver"].every(k => typeof f[k] === "boolean") && ["offen", "keine", "beigefuegt"].includes(f.objections));

function validSession(s: unknown, id: string): s is Record<string, any> {
  if (!record(s) || s.id !== id || !validDate(s.date) || typeof s.committee !== "string" || !s.committee.trim() || !["Entwurf", "Abgeschlossen"].includes(s.status)) return false;
  if (!Array.isArray(s.agenda) || !s.agenda.length || s.agenda.length > 1000) return false;
  const ids = new Set<string>();
  for (const a of s.agenda) {
    if (!record(a) || !validId(a.id) || ids.has(a.id) || ["number", "title", "description", "notes", "decision"].some(k => typeof a[k] !== "string")) return false;
    ids.add(a.id);
    if (a.confidential !== undefined && typeof a.confidential !== "boolean") return false;
    if (a.dialogue !== undefined && (!Array.isArray(a.dialogue) || a.dialogue.some((d: any) => !record(d) || !validId(d.id) || typeof d.speaker !== "string" || typeof d.text !== "string" || !["Wortbeitrag", "Vorschlag", "Einwand", "Frage", "Antwort"].includes(d.kind)))) return false;
    if (a.vote && (!record(a.vote) || ["yes", "no", "abstain", "notPresent", "eligible"].some(k => !Number.isSafeInteger(a.vote[k]) || a.vote[k] < 0) || typeof a.vote.wording !== "string")) return false;
  }
  for (const k of ["company", "start", "end", "location", "chair", "recorder", "guests", "extraNotes", "previousMinutesReference"]) if (typeof s[k] !== "string") return false;
  if (["start", "end"].some(k => s[k] !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s[k]))) return false;
  if (["fixedMembers", "absentFixed", "substituteMembers"].some(k => !Number.isSafeInteger(s[k]) || s[k] < 0) || s.absentFixed > s.fixedMembers) return false;
  if (typeof s.isSpecialSession !== "boolean" || typeof s.invitationSentOnTime !== "boolean" || !validFormalities(s.formalities)) return false;
  if (!Array.isArray(s.attachments) || s.attachments.some((a: any) => !record(a) || !validId(a.id) || typeof a.url !== "string" || typeof a.name !== "string" || typeof a.type !== "string" || !Number.isSafeInteger(a.size) || a.size < 0 || (a.includeInPrint !== undefined && typeof a.includeInPrint !== "boolean"))) return false;
  if (!Array.isArray(s.lateArrivals) || s.lateArrivals.some((a: any) => !record(a) || !validId(a.id) || !Number.isSafeInteger(a.count) || a.count < 1 || typeof a.time !== "string" || (a.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(a.time)))) return false;
  if (!Array.isArray(s.dialoguePersons) || s.dialoguePersons.some((v: any) => typeof v !== "string")) return false;
  if (!record(s.previousMinutesVote) || ["yes", "no", "notPresent"].some(k => !Number.isSafeInteger(s.previousMinutesVote[k]) || s.previousMinutesVote[k] < 0)) return false;
  return true;
}

async function cleanup(env: Storage, id: string, email: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.toLocaleLowerCase()));
  const owner = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const prefix = `attachments/${owner}/${id}/`;
  // Restart from the beginning after deleting a page; safe after partial failure.
  for (;;) {
    const listed = await env.BUCKET.list({ prefix });
    if (!listed.objects.length) break;
    await env.BUCKET.delete(listed.objects.map(o => o.key));
    if (!listed.truncated) break;
  }
  await env.DB.prepare("UPDATE protocol_deletions SET cleanup_pending = 0 WHERE id = ? AND owner_email = ?").bind(id, email).run();
}

export async function protocolsApi(request: Request, env: Storage): Promise<Response> {
  const email = request.headers.get("oai-authenticated-user-email")?.trim();
  if (!email) return json({ error: "Nicht angemeldet" }, 401);
  try {
    const url = new URL(request.url);
    if (request.method === "GET") {
      const id = url.searchParams.get("id");
      if (id) {
        const row = await env.DB.prepare("SELECT id, revision, session_date AS sessionDate, committee, status, payload, created_at AS createdAt, updated_at AS updatedAt FROM protocols WHERE id = ? AND owner_email = ? AND NOT EXISTS (SELECT 1 FROM protocol_deletions WHERE id = protocols.id)").bind(id, email).first<any>();
        if (!row) return json({ error: "Protokoll nicht gefunden oder gelöscht." }, 404);
        if (url.searchParams.get("versions") === "1") {
          const versions = await env.DB.prepare("SELECT id, created_at AS createdAt FROM protocol_recoveries WHERE protocol_id = ? AND owner_email = ? ORDER BY created_at DESC, id DESC LIMIT 120").bind(id, email).all();
          return json({ versions: versions.results });
        }
        const versionId = url.searchParams.get("versionId");
        if (versionId) {
          const v = await env.DB.prepare("SELECT id, payload, created_at AS createdAt FROM protocol_recoveries WHERE id = ? AND protocol_id = ? AND owner_email = ?").bind(versionId, id, email).first<any>();
          if (!v) return json({ error: "Version nicht gefunden." }, 404);
          return json({ version: { id: v.id, createdAt: v.createdAt, session: JSON.parse(v.payload) }, revision: row.revision });
        }
        const { payload, ...metadata } = row;
        return json({ protocol: { ...metadata, session: JSON.parse(payload) } });
      }
      const page = Number(url.searchParams.get("page") || 1);
      const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
      const from = url.searchParams.get("from") || "";
      const to = url.searchParams.get("to") || "";
      if (!Number.isSafeInteger(page) || page < 1 || (from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to)) return json({ error: "Bitte gültige Seiten- und Datumsangaben verwenden." }, 400);
      const trash = url.searchParams.get("trash") === "1";
      const where = "owner_email = ? AND (? = '' OR instr(lower(committee || ' ' || session_date || ' ' || status || ' ' || payload), lower(?)) > 0) AND (? = '' OR session_date >= ?) AND (? = '' OR session_date <= ?)" +
        (trash ? " AND EXISTS (SELECT 1 FROM protocol_deletions WHERE id = protocols.id AND cleanup_pending = 0)" : " AND NOT EXISTS (SELECT 1 FROM protocol_deletions WHERE id = protocols.id)");
      const args = [email, q, q, from, from, to, to];
      const count = await env.DB.prepare(`SELECT COUNT(*) AS total FROM protocols WHERE ${where}`).bind(...args).first<{total: number}>();
      const total = count?.total || 0;
      const actualPage = Math.min(page, Math.max(1, Math.ceil(total / 50)));
      const rows = await env.DB.prepare(`SELECT id, revision, session_date AS sessionDate, committee, status, updated_at AS updatedAt FROM protocols WHERE ${where} ORDER BY session_date DESC, updated_at DESC, id DESC LIMIT 50 OFFSET ?`).bind(...args, (actualPage - 1) * 50).all();
      const pending = await env.DB.prepare("SELECT id FROM protocol_deletions WHERE owner_email = ? AND cleanup_pending = 1").bind(email).all();
      return json({ protocols: rows.results, page: actualPage, total, pageSize: 50, pendingDeletions: pending.results });
    }
    if (request.method === "POST") {
      let body: any;
      try { body = await request.json(); } catch { return json({ error: "Ungültige Anfrage." }, 400); }
      if (record(body) && body.action === "restore") {
        if (!validId(body.id)) return json({error:"Ungültige Protokoll-ID."},400);
        const result = await env.DB.batch([
          env.DB.prepare("UPDATE protocols SET revision = revision + 1, last_write_id = NULL, updated_at = ? WHERE id = ? AND owner_email = ? AND EXISTS (SELECT 1 FROM protocol_deletions WHERE id = protocols.id AND owner_email = ? AND cleanup_pending = 0)").bind(new Date().toISOString(), body.id, email, email),
          env.DB.prepare("DELETE FROM protocol_deletions WHERE id = ? AND owner_email = ? AND cleanup_pending = 0 AND EXISTS (SELECT 1 FROM protocols WHERE id = ? AND owner_email = ?)").bind(body.id,email,body.id,email),
        ]);
        if (!result[0].meta.changes) return json({error:"Dieses Protokoll ist nicht im Papierkorb oder wurde bereits endgültig gelöscht."},404);
        return json({restored:true,id:body.id});
      }
      if (!record(body) || !validId(body.id) || !validSession(body.session, body.id)) return json({ error: "Sitzungsdaten sind unvollständig oder ungültig. Bitte Datum, Uhrzeiten und Eingaben prüfen." }, 400);
      if (!Number.isSafeInteger(body.revision) || body.revision < 0 || !validId(body.writeId)) return json({ error: "Diese Ansicht ist veraltet. Bitte Eingaben sichern und das Protokoll erneut aus dem Archiv öffnen." }, 428);
      const tombstone = await env.DB.prepare("SELECT owner_email FROM protocol_deletions WHERE id = ?").bind(body.id).first();
      if (tombstone) return json({ error: "Dieses Protokoll wurde gelöscht und kann nicht erneut gespeichert werden." }, 410);
      const existing = await env.DB.prepare("SELECT owner_email AS ownerEmail, revision, last_write_id AS lastWriteId, payload FROM protocols WHERE id = ?").bind(body.id).first<any>();
      if (existing && existing.ownerEmail !== email) return json({ error: "Kein Zugriff auf dieses Protokoll." }, 403);
      const payload = JSON.stringify(body.session);
      if (payload.length > 4_000_000) return json({ error: "Das Protokoll ist zu groß. Bitte Anlagen separat hochladen." }, 413);
      if (existing?.lastWriteId === body.writeId && existing.payload === payload) return json({ saved: true, revision: existing.revision, updatedAt: new Date().toISOString() });
      if (!existing && body.create !== true) return json({ error: "Protokoll nicht gefunden. Ein gelöschtes Protokoll wird nicht neu angelegt." }, 410);
      if ((existing && (body.create === true || existing.revision !== body.revision)) || (!existing && body.revision !== 0)) return json({ error: "Ein anderer Speicherstand liegt vor. Deine Eingaben bleiben geöffnet. Bitte den aktuellen Stand aus dem Archiv laden." }, 409);
      const stamp = new Date().toISOString();
      const write = existing
        ? env.DB.prepare("UPDATE protocols SET session_date = ?, committee = ?, status = ?, payload = ?, updated_at = ?, revision = revision + 1, last_write_id = ? WHERE id = ? AND owner_email = ? AND revision = ? AND NOT EXISTS (SELECT 1 FROM protocol_deletions WHERE id = ?)").bind(body.session.date, body.session.committee, body.session.status, payload, stamp, body.writeId, body.id, email, body.revision, body.id)
        : env.DB.prepare("INSERT INTO protocols (id, owner_email, session_date, committee, status, payload, updated_at, revision, last_write_id) SELECT ?, ?, ?, ?, ?, ?, ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM protocol_deletions WHERE id = ?) ON CONFLICT(id) DO NOTHING").bind(body.id, email, body.session.date, body.session.committee, body.session.status, payload, stamp, body.writeId, body.id);
      const statements = [write];
      if (body.recovery === true) {
        statements.push(env.DB.prepare("INSERT OR IGNORE INTO protocol_recoveries (id, protocol_id, owner_email, payload, created_at) SELECT ?, id, owner_email, payload, ? FROM protocols WHERE id = ? AND owner_email = ? AND last_write_id = ? AND revision = ?").bind(body.writeId, stamp, body.id, email, body.writeId, body.revision + 1));
        statements.push(env.DB.prepare("DELETE FROM protocol_recoveries WHERE owner_email = ? AND protocol_id = ? AND id IN (SELECT id FROM protocol_recoveries WHERE owner_email = ? AND protocol_id = ? ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET 120)").bind(email, body.id, email, body.id));
      }
      const result = await env.DB.batch(statements);
      if (!result[0].meta.changes) return json({ error: "Der Speicherstand wurde zwischenzeitlich geändert oder gelöscht. Bitte aus dem Archiv neu laden." }, 409);
      return json({ saved: true, revision: body.revision + 1, updatedAt: stamp });
    }
    if (request.method === "DELETE") {
      const id = url.searchParams.get("id");
      if (!validId(id)) return json({ error: "Ungültige Protokoll-ID." }, 400);
      const row = await env.DB.prepare("SELECT owner_email AS ownerEmail FROM protocols WHERE id = ? UNION ALL SELECT owner_email AS ownerEmail FROM protocol_deletions WHERE id = ? LIMIT 1").bind(id, id).first<any>();
      if (!row || row.ownerEmail !== email) return json({ error: "Protokoll nicht gefunden." }, 404);
      if (url.searchParams.get("purge") !== "1") {
        await env.DB.prepare("INSERT INTO protocol_deletions (id, owner_email, cleanup_pending) SELECT id, owner_email, 0 FROM protocols WHERE id = ? AND owner_email = ? ON CONFLICT(id) DO NOTHING").bind(id,email).run();
        return json({deleted:true,trashed:true,cleanupPending:false,id});
      }
      await env.DB.batch([
        env.DB.prepare("INSERT INTO protocol_deletions (id, owner_email) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET cleanup_pending = 1").bind(id, email),
        env.DB.prepare("DELETE FROM protocol_recoveries WHERE protocol_id = ? AND owner_email = ?").bind(id, email),
        env.DB.prepare("DELETE FROM decision_tracking WHERE protocol_id = ? AND owner_email = ?").bind(id, email),
        env.DB.prepare("DELETE FROM protocols WHERE id = ? AND owner_email = ?").bind(id, email),
      ]);
      try { await cleanup(env, id, email); }
      catch { return json({ deleted: true, cleanupPending: true, id, error: "Protokoll gelöscht. Anlagen konnten noch nicht vollständig entfernt werden. Bitte Bereinigung wiederholen." }, 202); }
      return json({ deleted: true, cleanupPending: false, id });
    }
    return json({ error: "Methode nicht erlaubt." }, 405);
  } catch (error) {
    console.error("Protocol storage operation failed", error);
    return json({ error: "Speicher vorübergehend nicht erreichbar. Bitte erneut versuchen." }, 503);
  }
}
