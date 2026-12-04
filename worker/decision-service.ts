import type { D1Database } from "./types";
import { type Tracking, extractDecisions, validTracking } from "../app/decision-register";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });
const validId = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

/** Beschlussregister: liest Beschlüsse aus allen nicht gelöschten Protokollen, speichert Umsetzungsstand und Frist separat. */
export async function decisionsApi(request: Request, env: { DB: D1Database }): Promise<Response> {
  const email = request.headers.get("oai-authenticated-user-email")?.trim();
  if (!email) return json({ error: "Nicht angemeldet" }, 401);
  try {
    if (request.method === "GET") {
      const rows = await env.DB.prepare("SELECT id, session_date AS sessionDate, committee, payload FROM protocols WHERE owner_email = ? AND NOT EXISTS (SELECT 1 FROM protocol_deletions WHERE id = protocols.id)").bind(email).all<any>();
      const tracked = await env.DB.prepare("SELECT protocol_id AS protocolId, item_id AS itemId, status, due_date AS dueDate, note FROM decision_tracking WHERE owner_email = ?").bind(email).all<any>();
      const map = new Map<string, Tracking>(tracked.results.map((t: any) => [`${t.protocolId}/${t.itemId}`, { status: t.status, dueDate: t.dueDate, note: t.note }]));
      return json({ decisions: extractDecisions(rows.results, map) });
    }
    if (request.method === "PUT") {
      let body: any;
      try { body = await request.json(); } catch { return json({ error: "Ungültige Anfrage." }, 400); }
      const protocolId: unknown = body?.protocolId, itemId: unknown = body?.itemId;
      if (!validId(protocolId) || !validId(itemId) || !validTracking(body)) return json({ error: "Ungültige Angaben zum Beschluss." }, 400);
      const owned = await env.DB.prepare("SELECT 1 FROM protocols WHERE id = ? AND owner_email = ? AND NOT EXISTS (SELECT 1 FROM protocol_deletions WHERE id = protocols.id)").bind(protocolId, email).first();
      if (!owned) return json({ error: "Protokoll nicht gefunden." }, 404);
      await env.DB.prepare("INSERT INTO decision_tracking (protocol_id, item_id, owner_email, status, due_date, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(protocol_id, item_id) DO UPDATE SET status = excluded.status, due_date = excluded.due_date, note = excluded.note, updated_at = excluded.updated_at WHERE decision_tracking.owner_email = excluded.owner_email")
        .bind(protocolId, itemId, email, body.status, body.dueDate, body.note, new Date().toISOString()).run();
      return json({ saved: true });
    }
    return json({ error: "Methode nicht erlaubt." }, 405);
  } catch (error) {
    console.error("Decision register failed", error);
    return json({ error: "Speicher vorübergehend nicht erreichbar. Bitte erneut versuchen." }, 503);
  }
}
