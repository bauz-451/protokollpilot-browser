/**
 * Reiter „Wissensbestand“: Unterlagen lokal einlesen, Regeldatei pflegen,
 * Obsidian-Vault als Zip exportieren. Gestaltung wird später gemeinsam festgelegt.
 */
import { useEffect, useRef, useState } from "react";
import { SUPPORTED_EXTENSIONS, convertFile, deleteDoc, listDocs, loadRules, saveDoc, saveRules } from "./knowledge/store";
import { DEFAULT_RULES, type KnowledgeDoc, buildObsidianVault, buildZip, headings } from "./knowledge/vault-files";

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

  async function refresh() { setDocs(await listDocs()); }
  useEffect(() => {
    void refresh();
    void loadRules().then((r) => { setRules(r); setSavedRules(r); });
  }, []);
  useEffect(() => {
    folderInput.current?.setAttribute("webkitdirectory", "");
  }, []);

  async function importFiles(list: FileList | null) {
    if (!list?.length) return;
    const files = Array.from(list);
    const lines: string[] = [];
    let done = 0;
    for (const file of files) {
      const lower = file.name.toLowerCase();
      if (!SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext))) { lines.push(`Übersprungen: ${file.name} (Format nicht unterstützt)`); continue; }
      setBusy(`Wird eingelesen: ${file.name} (${++done} von ${files.length})`);
      try {
        const doc = await convertFile(file, personal);
        await saveDoc(doc);
        lines.push(`Übernommen: ${file.name}${doc.note ? ` – ${doc.note}` : ""}`);
      } catch (e: any) {
        lines.push(`Fehler: ${file.name} – ${e?.message || "konnte nicht gelesen werden"}`);
      }
    }
    setBusy("");
    setReport(lines);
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
        <p className="muted">Möglich sind PDF, Word (.docx), Text und Markdown. Andere Dateien im Ordner werden übersprungen.</p>
        <label className="knowledgeCheck">
          <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
          Diese Unterlagen enthalten personenbezogene Daten (werden nicht für den Agenten freigegeben)
        </label>
        <div className="backupActions">
          <label className="upload primary">
            Dateien wählen
            <input type="file" multiple accept={SUPPORTED_EXTENSIONS.join(",")} onChange={(e) => { void importFiles(e.target.files); e.target.value = ""; }} disabled={!!busy} />
          </label>
          <label className="upload">
            Ganzen Ordner wählen
            <input ref={folderInput} type="file" multiple onChange={(e) => { void importFiles(e.target.files); e.target.value = ""; }} disabled={!!busy} />
          </label>
        </div>
        {busy && <p role="status">{busy}</p>}
        {report.length > 0 && (
          <ul className="knowledgeReport" aria-label="Ergebnis des Einlesens">
            {report.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        )}
      </section>

      <section className="knowledgeBox">
        <h3>Unterlagen ({docs.length}, davon {released} für den Agenten freigegeben)</h3>
        {docs.length === 0 && <p className="muted">Noch keine Unterlagen eingelesen.</p>}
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
                  <p className="muted">Quelle: {doc.fileName} · eingelesen {new Date(doc.importedAt).toLocaleString("de-DE")} · Abschnitte: {headings(doc.markdown).length}</p>
                  <pre>{doc.markdown}</pre>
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
