/** Beschlussregister über alle Sitzungen (reine Funktionen, ohne Abhängigkeiten). */
export type DecisionStatus = "offen" | "in Arbeit" | "erledigt";
export const DECISION_STATUSES: DecisionStatus[] = ["offen", "in Arbeit", "erledigt"];

export type Tracking = { status: DecisionStatus; dueDate: string; note: string };

export type DecisionEntry = Tracking & {
  protocolId: string;
  itemId: string;
  sessionDate: string;
  committee: string;
  number: string;
  title: string;
  decision: string;
  vote: { yes: number; no: number; abstain: number } | null;
};

type ProtocolRow = { id: string; sessionDate: string; committee: string; payload: string };

const emptyTracking = (): Tracking => ({ status: "offen", dueDate: "", note: "" });

/** Alle TOPs mit Beschlusswortlaut oder Abstimmung, neueste Sitzung zuerst. */
export function extractDecisions(rows: ProtocolRow[], tracking: Map<string, Tracking>): DecisionEntry[] {
  const out: DecisionEntry[] = [];
  for (const row of rows) {
    let session: any;
    try { session = JSON.parse(row.payload); } catch { continue; }
    for (const item of Array.isArray(session?.agenda) ? session.agenda : []) {
      const decision = String(item?.decision || item?.vote?.wording || "").trim();
      if (!decision && !item?.vote) continue;
      const vote = item?.vote ? { yes: Number(item.vote.yes) || 0, no: Number(item.vote.no) || 0, abstain: Number(item.vote.abstain) || 0 } : null;
      out.push({
        protocolId: row.id,
        itemId: String(item.id),
        sessionDate: row.sessionDate,
        committee: row.committee,
        number: String(item.number || ""),
        title: String(item.title || ""),
        decision,
        vote,
        ...(tracking.get(`${row.id}/${item.id}`) || emptyTracking()),
      });
    }
  }
  return out.sort((a, b) => b.sessionDate.localeCompare(a.sessionDate) || a.number.localeCompare(b.number, "de", { numeric: true }));
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validTracking(value: unknown): value is Tracking {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return DECISION_STATUSES.includes(v.status as DecisionStatus) &&
    typeof v.dueDate === "string" && (v.dueDate === "" || DATE.test(v.dueDate)) &&
    typeof v.note === "string" && v.note.length <= 2000;
}

/** Überfällig: Frist liegt vor heute und der Beschluss ist nicht erledigt. today im Format JJJJ-MM-TT. */
export const isOverdue = (entry: Tracking, today: string) => entry.status !== "erledigt" && entry.dueDate !== "" && entry.dueDate < today;

export function filterDecisions(entries: DecisionEntry[], status: DecisionStatus | "alle" | "ueberfaellig", query: string, today: string) {
  const q = query.trim().toLowerCase();
  return entries.filter((e) =>
    (status === "alle" || (status === "ueberfaellig" ? isOverdue(e, today) : e.status === status)) &&
    (!q || `${e.title} ${e.decision} ${e.note} ${e.number}`.toLowerCase().includes(q)));
}
