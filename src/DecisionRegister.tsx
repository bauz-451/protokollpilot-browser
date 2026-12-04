/** Beschlussregister (V4): alle Beschlüsse aller Sitzungen mit Umsetzungsstand, selbst eingetragener Frist und Notiz. */
import { useEffect, useMemo, useState } from "react";
import { type DecisionEntry, type DecisionStatus, DECISION_STATUSES, filterDecisions, isOverdue } from "../app/decision-register";

const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
const formatDate = (value: string) => value.split("-").reverse().join(".");

export function DecisionRegister({ onOpenProtocol }: { onOpenProtocol: (id: string) => void }) {
  const [entries, setEntries] = useState<DecisionEntry[] | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<DecisionStatus | "alle" | "ueberfaellig">("alle");
  const [query, setQuery] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch("/api/decisions", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Beschlüsse konnten nicht geladen werden.");
        setEntries(data.decisions);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setEntries([]);
      }
    })();
  }, []);

  async function change(entry: DecisionEntry, patch: Partial<DecisionEntry>) {
    const next = { ...entry, ...patch };
    setEntries((list) => list?.map((e) => (e.protocolId === entry.protocolId && e.itemId === entry.itemId ? next : e)) ?? null);
    const response = await fetch("/api/decisions", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ protocolId: next.protocolId, itemId: next.itemId, status: next.status, dueDate: next.dueDate, note: next.note }),
    });
    if (!response.ok) setError((await response.json()).error || "Änderung konnte nicht gespeichert werden.");
    else setError("");
  }

  const now = today();
  const shown = useMemo(() => filterDecisions(entries || [], status, query, now), [entries, status, query, now]);
  const overdue = (entries || []).filter((e) => isOverdue(e, now)).length;
  const open = (entries || []).filter((e) => e.status !== "erledigt").length;

  return (
    <section className="registerPage">
      <p className="micro">
        Alle Beschlüsse aus gespeicherten Protokollen. Umsetzungsstand, Frist und Notiz trägst du selbst ein; die App berechnet keine Fristen.
        Protokolle im Papierkorb erscheinen nicht.
      </p>
      <div className="registerSummary">
        <span><b>{entries?.length ?? "–"}</b> Beschlüsse</span>
        <span><b>{open}</b> nicht erledigt</span>
        <span className={overdue ? "registerOverdue" : ""}><b>{overdue}</b> Frist überschritten</span>
      </div>
      <div className="registerFilters">
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="alle">Alle</option>
            {DECISION_STATUSES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
            <option value="ueberfaellig">Frist überschritten</option>
          </select>
        </label>
        <label>
          Suche
          <input type="search" value={query} placeholder="Titel, Wortlaut oder Notiz" onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      {error && <p className="backupWarn" role="alert">{error}</p>}
      {entries === null ? (
        <p className="micro">Beschlüsse werden geladen …</p>
      ) : !shown.length ? (
        <p className="registerEmpty">{entries.length ? "Keine Beschlüsse für diese Auswahl." : "Noch keine Beschlüsse. Beschlüsse erscheinen hier, sobald ein Protokoll mit Beschlusswortlaut oder Abstimmung gespeichert ist."}</p>
      ) : (
        <div className="registerList">
          {shown.map((e) => (
            <article key={`${e.protocolId}/${e.itemId}`} className={`registerItem ${isOverdue(e, now) ? "registerItemOverdue" : ""} registerStatus-${e.status.replace(" ", "-")}`} aria-label={`Beschluss TOP ${e.number} vom ${formatDate(e.sessionDate)}`}>
              <div className="registerHead">
                <span>{formatDate(e.sessionDate)} · TOP {e.number}</span>
                <b>{e.title || "Ohne Titel"}</b>
                <button type="button" className="secondary" onClick={() => onOpenProtocol(e.protocolId)}>Protokoll öffnen</button>
              </div>
              <p className="registerDecision">{e.decision || "Kein Beschlusswortlaut erfasst."}</p>
              {e.vote && <p className="micro">Abstimmung: {e.vote.yes} Ja · {e.vote.no} Nein · {e.vote.abstain} Enthaltungen</p>}
              <div className="registerFields">
                <label>
                  Umsetzung
                  <select value={e.status} onChange={(ev) => void change(e, { status: ev.target.value as DecisionStatus })}>
                    {DECISION_STATUSES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}
                  </select>
                </label>
                <label>
                  Frist
                  <input type="date" value={e.dueDate} onChange={(ev) => void change(e, { dueDate: ev.target.value })} />
                </label>
                <label className="registerNote">
                  Notiz
                  <input
                    type="text"
                    maxLength={2000}
                    defaultValue={e.note}
                    placeholder="z. B. Stand der Umsetzung"
                    onBlur={(ev) => { if (ev.target.value !== e.note) void change(e, { note: ev.target.value }); }}
                  />
                </label>
              </div>
              {isOverdue(e, now) && <p className="registerOverdueText">Frist überschritten</p>}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
