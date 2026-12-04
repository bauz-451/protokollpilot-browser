/**
 * Reiter „Wissensbestand“: Unterlagen lokal einlesen, Regeldatei pflegen,
 * Obsidian-Vault als Zip exportieren. Gestaltung wird später gemeinsam festgelegt.
 */
import { useEffect, useRef, useState } from "react";
import { type FileKind, classify, convertFile, deleteDoc, filePath, importStatus, listDocs, loadRules, releaseOcr, saveDoc, saveRules } from "./knowledge/store";
import { ACTIVITY_EVENT } from "./VaultGate";
import { DEFAULT_RULES, type KnowledgeDoc, buildObsidianVault, buildZip, comparableText, duplicateGroups, duplicatesToDelete, headings } from "./knowledge/vault-files";

type Planned = { file: File; kind: FileKind; replaces?: KnowledgeDoc };
type Plan = { neu: Planned[]; geaendert: Planned[]; vorhanden: string[]; keinDokument: string[] };
const PREVIEW_LIMIT = 200_000;

export function KnowledgeBase() {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([]);
  const [rules, setRules] = useState("");
  const [savedRules, setSavedRules] = useState("");
  const [personal, setPersonal] = useState(false);
  const [busy, setBusy] = useState("");
  const [report, setReport] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [includePersonal, setIncludePersonal] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [replaceChanged, setReplaceChanged] = useState(true);
  const [checking, setChecking] = useState("");
  const [dupes, setDupes] = useState<{ groups: KnowledgeDoc[][] } | null>(null);
  const [dupesIncludeReleased, setDupesIncludeReleased] = useState(false);
  const dupeRemove = new Set((dupes?.groups || []).flatMap((g) => duplicatesToDelete(g, { includeReleased: dupesIncludeReleased }).map((d) => d.id)));
  const [dupeMessage, setDupeMessage] = useState("");

  async function refresh() { setDocs(await listDocs()); }
  useEffect(() => {
    void refresh();
    void loadRules().then((r) => { setRules(r); setSavedRules(r); });
  }, []);
  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
  }, []);

  const cancelRef = useRef(false);

  /** Schritt 1: Vor dem Einlesen prüfen, was neu, geändert oder schon vorhanden ist. */
  async function prepare(list: FileList | null) {
    if (!list?.length) return;
    const files = Array.from(list).sort((x, y) => filePath(x).localeCompare(filePath(y), "de"));
    setReport([]);
    setPlan(null);
    const known = await listDocs();
    const next: Plan = { neu: [], geaendert: [], vorhanden: [], keinDokument: [] };
    let n = 0;
    for (const file of files) {
      setChecking(`Prüfe ${++n} von ${files.length} …`);
      const status = importStatus(known, file);
      if (status.status === "vorhanden") { next.vorhanden.push(filePath(file)); continue; }
      const kind = await classify(file).catch((): FileKind => ({ kind: "skip", reason: "Datei konnte nicht geöffnet werden" }));
      if (kind.kind === "skip") { next.keinDokument.push(`${filePath(file)} (${kind.reason})`); continue; }
      if (status.status === "geaendert") next.geaendert.push({ file, kind, replaces: status.doc });
      else next.neu.push({ file, kind });
    }
    setChecking("");
    setPlan(next);
  }

  /** Schritt 2: Nur neue (und auf Wunsch geänderte) Dateien einlesen. */
  async function runImport(current: Plan) {
    const todo = [...current.neu, ...(replaceChanged ? current.geaendert : [])];
    setPlan(null);
    const lines: string[] = [];
    const push = (line: string) => { lines.push(line); setReport([...lines]); };
    cancelRef.current = false;
    let n = 0;
    for (const item of todo) {
      n++;
      const path = filePath(item.file);
      if (cancelRef.current) { push(`Abgebrochen vor: ${path}`); break; }
      const label = `Datei ${n} von ${todo.length}: ${path}`;
      setBusy(label);
      try {
        const doc = await convertFile(item.file, item.replaces ? item.replaces.personal : personal, (step) => {
          setBusy(`${label} – ${step}`);
          window.dispatchEvent(new Event(ACTIVITY_EVENT));
        }, undefined, item.kind);
        if (item.replaces) {
          await saveDoc({ ...doc, id: item.replaces.id, agentRelease: item.replaces.agentRelease });
          push(`Aktualisiert: ${path}${doc.note ? ` – ${doc.note}` : ""}`);
        } else {
          await saveDoc(doc);
          push(`Übernommen: ${path}${doc.note ? ` – ${doc.note}` : ""}`);
        }
      } catch (e: any) {
        push(`Fehler: ${path} – ${e?.message || "konnte nicht gelesen werden"}`);
      }
      window.dispatchEvent(new Event(ACTIVITY_EVENT));
      await refresh();
    }
    if (!todo.length) push("Nichts einzulesen – alle gewählten Dateien sind bereits im Wissensbestand.");
    setBusy("");
    await releaseOcr();
    await refresh();
  }

  /** Doppelte Unterlagen suchen und zur Bestätigung anzeigen. Gelöscht wird erst nach Klick. */
  async function findDuplicates() {
    setDupeMessage("");
    const all = await listDocs();
    const hashes = new Map<string, string>();
    for (const d of all) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(comparableText(d.markdown)));
      hashes.set(d.id, Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""));
    }
    const groups = duplicateGroups(all, (d) => hashes.get(d.id)!);
    if (!groups.length) { setDupes(null); setDupeMessage("Keine doppelten Unterlagen gefunden."); return; }
    setDupesIncludeReleased(false);
    setDupes({ groups });
  }

  async function deleteDuplicates() {
    if (!dupes) return;
    const ids = [...dupeRemove];
    for (const id of ids) await deleteDoc(id);
    setDupes(null);
    setDupeMessage(`${ids.length} doppelte Kopie(n) gelöscht.`);
    await refresh();
  }

  async function update(doc: KnowledgeDoc, change: Partial<KnowledgeDoc>) {
    await saveDoc({ ...doc, ...change });
    await refresh();
  }

  async function remove(doc: KnowledgeDoc) {
    if (!window.confirm(`„${doc.title}“ aus dem Wissensbestand löschen?`)) return;
    await deleteDoc(doc.id);
    await refresh();
  }

  async function storeRules() {
    await saveRules(rules);
    setSavedRules(rules);
  }

  function exportVault() {
    const files = buildObsidianVault(docs, rules, { includePersonal });
    const zip = buildZip(files);
    const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `ProtokollPilot-Wissen-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  const released = docs.filter((d) => d.agentRelease).length;

  return (
    <div className="securityPage knowledgePage">
      <h2>Wissensbestand</h2>
      <p className="muted">
        Unterlagen werden nur in diesem Browser in Text umgewandelt und verschlüsselt im Tresor gespeichert. Es wird nichts hochgeladen.
        Der KI-Agent darf später ausschließlich freigegebene Unterlagen und die Regeldatei verwenden.
      </p>

      <section className="knowledgeBox">
        <h3>Unterlagen einlesen</h3>
        <p className="muted">Gelesen werden PDF (auch eingescannt, per Texterkennung), Word (.docx), Excel (.xlsx), PowerPoint (.pptx), Bilder (Texterkennung), Text, Markdown und Quelltext. Übersprungen werden nur Programme, Archive und Mediendateien.</p>
        <label className="knowledgeCheck">
          <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
          Diese Unterlagen enthalten personenbezogene Daten (werden nicht für den Agenten freigegeben)
        </label>
        <div className="backupActions">
          <label className="upload primary">
            Dateien wählen
            <input type="file" multiple onChange={(e) => { void prepare(e.target.files); e.target.value = ""; }} disabled={!!busy || !!checking} />
          </label>
          <label className="upload">
            Ganzen Ordner wählen
            <input ref={folderInput} type="file" multiple onChange={(e) => { void prepare(e.target.files); e.target.value = ""; }} disabled={!!busy || !!checking} />
          </label>
        </div>
        <p className="muted">Vor dem Einlesen prüft die App, welche Dateien schon im Wissensbestand sind. Eingelesen wird erst nach deiner Bestätigung, und nur, was neu oder geändert ist.</p>
        {checking && <p role="status">{checking}</p>}
        {plan && (
          <div className="knowledgeCheckResult" aria-label="Prüfung vor dem Einlesen">
            <p>
              <b>Prüfung vor dem Einlesen:</b> Neu: {plan.neu.length} · Geändert: {plan.geaendert.length} · Bereits vorhanden: {plan.vorhanden.length} · Kein Dokument: {plan.keinDokument.length}
            </p>
            {plan.neu.length > 0 && (<details open><summary>Neu ({plan.neu.length})</summary><ul className="knowledgeReport">{plan.neu.map((x) => <li key={filePath(x.file)}>{filePath(x.file)}</li>)}</ul></details>)}
            {plan.geaendert.length > 0 && (
              <details open>
                <summary>Geändert seit dem letzten Einlesen ({plan.geaendert.length})</summary>
                <ul className="knowledgeReport">{plan.geaendert.map((x) => <li key={filePath(x.file)}>{filePath(x.file)}</li>)}</ul>
                <label className="knowledgeCheck"><input type="checkbox" checked={replaceChanged} onChange={(e) => setReplaceChanged(e.target.checked)} /> Geänderte Dateien neu einlesen und alte Fassung ersetzen</label>
              </details>
            )}
            {plan.vorhanden.length > 0 && (<details><summary>Bereits vorhanden, werden übersprungen ({plan.vorhanden.length})</summary><ul className="knowledgeReport">{plan.vorhanden.map((f) => <li key={f}>{f}</li>)}</ul></details>)}
            {plan.keinDokument.length > 0 && (<details><summary>Kein Dokument, wird nicht übernommen ({plan.keinDokument.length})</summary><ul className="knowledgeReport">{plan.keinDokument.map((f) => <li key={f}>{f}</li>)}</ul></details>)}
            <div className="backupActions">
              {(() => {
                const count = plan.neu.length + (replaceChanged ? plan.geaendert.length : 0);
                return count > 0
                  ? <button className="primary" onClick={() => void runImport(plan)}>{count} Datei(en) einlesen</button>
                  : <p><b>Alle gewählten Dateien sind bereits im Wissensbestand – nichts einzulesen.</b></p>;
              })()}
              <button className="secondary" onClick={() => setPlan(null)}>Abbrechen</button>
            </div>
          </div>
        )}
        {busy && (
          <p role="status">
            {busy}{" "}
            <button className="secondary" onClick={() => { cancelRef.current = true; }}>Nach dieser Datei abbrechen</button>
          </p>
        )}
        {report.length > 0 && (
          <ul className="knowledgeReport" aria-label="Ergebnis des Einlesens">
            {report.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        )}
      </section>

      <section className="knowledgeBox">
        <h3>Unterlagen ({docs.length}, davon {released} für den Agenten freigegeben)</h3>
        {docs.length === 0 && <p className="muted">Noch keine Unterlagen eingelesen.</p>}
        {docs.length > 1 && (
          <div className="backupActions">
            <button className="secondary" onClick={() => void findDuplicates()}>Doppelte Unterlagen suchen</button>
          </div>
        )}
        {dupeMessage && <p role="status">{dupeMessage}</p>}
        {dupes && (
          <div className="knowledgeCheckResult" aria-label="Doppelte Unterlagen">
            <p>
              <b>{dupes.groups.length} Unterlage(n) sind mehrfach vorhanden.</b> {dupesIncludeReleased
                ? " Von jeder Unterlage bleibt genau ein Eintrag (der zuletzt eingelesene freigegebene)."
                : " Gelöscht werden nur Kopien, die nicht für den Agenten freigegeben sind; von jeder Unterlage bleibt mindestens ein Eintrag erhalten."}
            </p>
            <label className="knowledgeCheck">
              <input type="checkbox" checked={dupesIncludeReleased} onChange={(e) => setDupesIncludeReleased(e.target.checked)} />
              Auch doppelte freigegebene Kopien löschen, sodass je Unterlage nur ein Eintrag bleibt
            </label>
            {dupes.groups.map((group) => (
              <div key={group[0].id} className="knowledgeDupeGroup">
                <b>{group[0].title}</b>
                <ul className="knowledgeReport">
                  {group.map((d) => (
                    <li key={d.id}>
                      {dupeRemove.has(d.id) ? "wird gelöscht" : "bleibt"} – {d.path || d.fileName} · {d.agentRelease ? "freigegeben" : "nicht freigegeben"} · eingelesen {new Date(d.importedAt).toLocaleString("de-DE")}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div className="backupActions">
              {dupeRemove.size > 0
                ? <button className="primary" onClick={() => void deleteDuplicates()}>{dupeRemove.size} Kopie(n) löschen</button>
                : <p><b>Alle doppelten Einträge sind freigegeben – es wird nichts gelöscht.</b></p>}
              <button className="secondary" onClick={() => setDupes(null)}>Abbrechen</button>
            </div>
          </div>
        )}
        <ul className="knowledgeList">
          {docs.map((doc) => (
            <li key={doc.id}>
              <div className="knowledgeRow">
                <button className="linkButton" onClick={() => setOpen(open === doc.id ? null : doc.id)}>{doc.title}</button>
                <label className="knowledgeCheck">
                  <input type="checkbox" checked={doc.personal} onChange={(e) => void update(doc, { personal: e.target.checked, agentRelease: e.target.checked ? false : doc.agentRelease })} />
                  personenbezogen
                </label>
                <label className="knowledgeCheck">
                  <input type="checkbox" checked={doc.agentRelease} onChange={(e) => {
                    if (e.target.checked && doc.personal && !window.confirm("Dieses Dokument enthält personenbezogene Daten. Wirklich für den KI-Agenten freigeben?")) return;
                    void update(doc, { agentRelease: e.target.checked });
                  }} />
                  für Agent freigegeben
                </label>
                <button className="secondary" onClick={() => void remove(doc)}>Löschen</button>
              </div>
              {doc.note && <p className="backupWarn">{doc.note}</p>}
              {open === doc.id && (
                <div className="knowledgePreview">
                  <p className="muted">Quelle: {doc.path || doc.fileName} · eingelesen {new Date(doc.importedAt).toLocaleString("de-DE")} · Abschnitte: {headings(doc.markdown).length}</p>
                  <pre>{doc.markdown.length > PREVIEW_LIMIT ? doc.markdown.slice(0, PREVIEW_LIMIT) + "\n\n… (Vorschau gekürzt, das Dokument ist vollständig gespeichert)" : doc.markdown}</pre>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="knowledgeBox">
        <h3>Regeldatei für den KI-Agenten</h3>
        <p className="muted">Verbindliche Regeln, die der Agent bei jeder Antwort befolgen muss. Wird verschlüsselt gespeichert.</p>
        <textarea className="knowledgeRules" aria-label="Regeldatei" value={rules} onChange={(e) => setRules(e.target.value)} rows={18} />
        <div className="backupActions">
          <button className="primary" onClick={() => void storeRules()} disabled={rules === savedRules}>Regeln speichern</button>
          <button className="secondary" onClick={() => setRules(DEFAULT_RULES)}>Ausgangsfassung wiederherstellen</button>
        </div>
      </section>

      <section className="knowledgeBox">
        <h3>Als Obsidian-Vault exportieren</h3>
        <p className="backupWarn">
          Achtung: Die Zip-Datei ist nicht verschlüsselt. Bitte nur auf einem verschlüsselten Laufwerk (z. B. mit BitLocker) ablegen und nicht in Cloud-Ordnern.
        </p>
        <label className="knowledgeCheck">
          <input type="checkbox" checked={includePersonal} onChange={(e) => setIncludePersonal(e.target.checked)} />
          Personenbezogene Unterlagen mit exportieren
        </label>
        <div className="backupActions">
          <button className="primary" onClick={exportVault}>Vault als Zip herunterladen</button>
        </div>
      </section>
    </div>
  );
}
