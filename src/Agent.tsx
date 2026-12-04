/**
 * Reiter „KI-Agent“: beantwortet Fragen ausschließlich aus den freigegebenen
 * Unterlagen des Wissensbestands, mit Quellenangabe je Aussage.
 * Das Sprachmodell läuft im Browser; es wird nur aus dem Browser-Cache geladen.
 */
import { useEffect, useRef, useState } from "react";
import { type ChatEntry, deleteAllChats, listChats, saveChat } from "./agent/chats";
import { type Hardware, type Hit, type ModelBase, MODELS, buildIndex, buildMessages, checkAnswer, citation, gapMessage, isDeadlineQuestion, modelId, recommend, search } from "./agent/core";
import { listDocs, loadRules } from "./knowledge/store";
import { ACTIVITY_EVENT } from "./VaultGate";

type EngineModule = typeof import("./agent/engine");
let engineModule: Promise<EngineModule> | null = null;
/** Die Modell-Bibliothek ist groß und wird erst im Reiter „KI-Agent“ geladen. */
const engineApi = () => (engineModule ||= import("./agent/engine"));

const SEARCH_URL = "https://duckduckgo.com/?q=";
const CRASHED_KEY = "protokollpilot:modell-abgestuerzt";

/** Modelle, bei denen die Grafikkarte auf diesem Gerät abgebrochen hat (nur Modellnamen, keine Inhalte). */
function readCrashed(): string[] {
  try { return JSON.parse(localStorage.getItem(CRASHED_KEY) || "[]"); } catch { return []; }
}
function writeCrashed(list: string[]) {
  try { localStorage.setItem(CRASHED_KEY, JSON.stringify(list)); } catch { /* nicht verfügbar */ }
}
const vram = (b: ModelBase) => MODELS.find((m) => m.id === b)!.vramMB;
const smaller = (b: ModelBase) => MODELS.find((m) => m.vramMB < vram(b))?.id ?? null;

function toSources(hits: Hit[]) {
  return hits.map((h) => ({ docTitle: h.docTitle, section: h.section, text: h.text.slice(0, 1500) }));
}

export function Agent() {
  const [hw, setHw] = useState<Hardware | null>(null);
  const [base, setBase] = useState<ModelBase | null>(null);
  const [cached, setCached] = useState<ModelBase[]>([]);
  const [loaded, setLoaded] = useState("");
  const [progress, setProgress] = useState("");
  const [modelError, setModelError] = useState("");
  const [chats, setChats] = useState<ChatEntry[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState("");
  const [draft, setDraft] = useState("");
  const [released, setReleased] = useState<number | null>(null);
  const [crashed, setCrashed] = useState<string[]>(readCrashed);
  const [searchFor, setSearchFor] = useState<{ id: string; query: string } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  async function refreshModels(f16 = hw?.f16 ?? true) {
    const api = await engineApi();
    setCached(await api.cachedModels(f16));
    setLoaded(api.loadedModel());
  }

  useEffect(() => {
    void (async () => {
      const docs = await listDocs();
      setReleased(docs.filter((d) => d.agentRelease).length);
      setChats(await listChats());
      const api = await engineApi();
      const found = await api.detectHardware();
      setHw(found);
      setBase(recommend(found).base);
      setCached(await api.cachedModels(found.f16));
      setLoaded(api.loadedModel());
    })();
  }, []);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [chats.length, draft]);

  const rec = hw ? recommend(hw) : null;
  const id = base && hw ? modelId(base, hw.f16) : "";
  const isCached = !!base && cached.includes(base);

  function handleGpuLoss(error: unknown) {
    if (!(error instanceof Error) || error.name !== "GpuLostError" || !base) return false;
    const next = smaller(base);
    const list = [...new Set([...crashed, base])];
    setCrashed(list);
    writeCrashed(list);
    setLoaded("");
    setProgress("");
    setModelError(`${error.message}${next ? ` Ich habe „${MODELS.find((m) => m.id === next)!.label}“ ausgewählt.` : ""}`);
    if (next) setBase(next);
    return true;
  }

  async function start() {
    if (!id || !base) return;
    const tooBig = rec?.base && vram(base) > vram(rec.base);
    if (crashed.includes(base) && !window.confirm("Mit diesem Modell ist die Grafikkarte auf diesem Gerät schon einmal abgebrochen. Trotzdem starten?")) return;
    if (!crashed.includes(base) && tooBig && !window.confirm("Dieses Modell ist größer als für dein Gerät empfohlen. Reicht der Grafikspeicher nicht, bricht die Grafikkarte ab. Trotzdem starten?")) return;
    setModelError("");
    setProgress("Modell wird gestartet …");
    const keepAlive = setInterval(() => window.dispatchEvent(new Event(ACTIVITY_EVENT)), 30_000);
    try {
      const api = await engineApi();
      await api.loadModel(id, (text, fraction) => setProgress(`${Math.round(fraction * 100)} % – ${text}`));
      setLoaded(api.loadedModel());
      setProgress("");
    } catch (error) {
      setProgress("");
      if (!handleGpuLoss(error)) setModelError(error instanceof Error ? error.message : String(error));
    } finally {
      clearInterval(keepAlive);
    }
  }

  async function stop() {
    await (await engineApi()).unloadModel();
    setLoaded("");
  }

  async function ask(event: React.FormEvent) {
    event.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    setModelError("");
    setBusy("Wissensbestand wird durchsucht …");
    setDraft("");
    const keepAlive = setInterval(() => window.dispatchEvent(new Event(ACTIVITY_EVENT)), 30_000);
    const entry: ChatEntry = { id: crypto.randomUUID(), at: new Date().toISOString(), question: q, kind: "luecke", text: "", sources: [] };
    try {
      const docs = await listDocs();
      setReleased(docs.filter((d) => d.agentRelease).length);
      const hits = search(buildIndex(docs), q, 5);
      if (!hits.length) {
        entry.text = gapMessage(q, "");
      } else if (!loaded) {
        entry.kind = "fundstellen";
        entry.text = "Es ist kein Sprachmodell gestartet. Diese Stellen im Wissensbestand passen zur Frage:";
        entry.sources = toSources(hits);
      } else {
        setBusy("Antwort wird erstellt …");
        const api = await engineApi();
        const raw = await api.generate(buildMessages(await loadRules(), q, hits), (t) => setDraft(t));
        const checked = checkAnswer(raw, hits);
        entry.model = loaded;
        if (checked.kind === "luecke") {
          entry.text = gapMessage(q, checked.missing);
        } else {
          entry.kind = "antwort";
          entry.text = checked.text;
          entry.unbelegt = checked.unbelegt;
          entry.datumUnbelegt = checked.datumUnbelegt;
          entry.sources = toSources(checked.cited);
        }
      }
      if (entry.kind !== "luecke" && isDeadlineQuestion(q)) entry.frist = true;
      await saveChat(entry);
      setChats((list) => [...list, entry]);
      setQuestion("");
    } catch (error) {
      if (!handleGpuLoss(error)) {
        setModelError(error instanceof Error ? error.message : String(error));
        setLoaded((await engineApi()).loadedModel());
      }
    } finally {
      clearInterval(keepAlive);
      setBusy("");
      setDraft("");
    }
  }

  async function approveSearch(entry: ChatEntry, query: string) {
    const q = query.trim();
    if (!q) return;
    const updated = { ...entry, internet: { query: q, at: new Date().toISOString() } };
    await saveChat(updated);
    setChats((list) => list.map((c) => (c.id === entry.id ? updated : c)));
    setSearchFor(null);
    window.open(SEARCH_URL + encodeURIComponent(q), "_blank", "noopener,noreferrer");
  }

  async function clearHistory() {
    if (!window.confirm("Den gesamten Verlauf des KI-Agenten löschen?")) return;
    await deleteAllChats();
    setChats([]);
  }

  return (
    <div className="securityPage agentPage">
      <h2>KI-Agent</h2>
      <p className="muted">
        Der Agent antwortet nur aus den für ihn freigegebenen Unterlagen im Wissensbestand und belegt jede Aussage mit Dokument und Abschnitt.
        Das Sprachmodell läuft in diesem Browser; Fragen und Antworten verlassen das Gerät nicht und werden verschlüsselt gespeichert.
      </p>

      <section className="knowledgeBox" aria-label="Sprachmodell">
        <h3>Sprachmodell</h3>
        {!hw && <p>Grafikkarte wird erkannt …</p>}
        {hw && rec && <p>{rec.reason}</p>}
        {hw?.webgpu && (
          <>
            <fieldset className="agentModels">
              <legend>Modell wählen</legend>
              {MODELS.map((m) => (
                <label key={m.id} className="knowledgeCheck">
                  <input type="radio" name="modell" checked={base === m.id} onChange={() => setBase(m.id)} disabled={!!loaded || !!progress} />
                  <span>
                    {m.label} · Download ca. {m.downloadGB.toLocaleString("de-DE")} GB
                    {rec?.base === m.id ? " · empfohlen" : ""}
                    {cached.includes(m.id) ? " · heruntergeladen" : ""}
                    {crashed.includes(m.id) ? " · auf diesem Gerät abgebrochen" : rec?.base && m.vramMB > vram(rec.base) ? " · größer als empfohlen" : ""}
                  </span>
                </label>
              ))}
            </fieldset>
            {loaded ? (
              <div className="backupActions">
                <p><b>Gestartet:</b> {loaded}</p>
                <button className="secondary" onClick={() => void stop()}>Modell beenden</button>
              </div>
            ) : isCached ? (
              <div className="backupActions">
                <button className="primary" disabled={!!progress} onClick={() => void start()}>Modell starten</button>
              </div>
            ) : base ? (
              <div className="agentDownload">
                <p>
                  Dieses Modell ist noch nicht auf dem Gerät. Der Download läuft auf einer eigenen Seite, die als einzige Verbindungen zu Hugging Face (Modelldateien) und GitHub (Modellprogramm) aufbauen darf.
                  Dabei wird nur deine IP-Adresse sichtbar, keine Inhalte aus der App. Danach läuft der Agent ohne Internet.
                </p>
                <div className="backupActions">
                  <a className="primary buttonLink" href={`modell.html?modell=${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer">Modell herunterladen (neue Seite)</a>
                  <button className="secondary" onClick={() => void refreshModels()}>Erneut prüfen</button>
                </div>
              </div>
            ) : null}
            {progress && <p role="status">{progress}</p>}
          </>
        )}
        {modelError && <p className="vaultError" role="alert">{modelError}</p>}
      </section>

      <section className="knowledgeBox" aria-label="Fragen an den Agenten">
        <h3>Fragen</h3>
        {released === 0 && <p className="backupWarn">Im Wissensbestand ist noch keine Unterlage für den Agenten freigegeben.</p>}
        <div className="agentChat">
          {chats.map((c) => (
            <article key={c.id} className="agentEntry">
              <p className="agentQuestion"><b>Frage:</b> {c.question}</p>
              <div className={`agentAnswer agent-${c.kind}`}>
                {c.kind === "antwort" && <p className="agentDraftBadge">Entwurf – vor Verwendung anhand der Quellen prüfen</p>}
                <p className="agentText">{c.text}</p>
                {c.frist && <p className="backupWarn">Fristen berechnet der Agent nicht. Fristbeginn und Fristende bitte selbst anhand der zitierten Stelle bestimmen und prüfen.</p>}
                {!!c.datumUnbelegt?.length && <p className="backupWarn">Diese Daten stehen in keiner Quelle und sind vermutlich vom Sprachmodell errechnet – nicht verwenden, ohne sie zu prüfen: {c.datumUnbelegt.join(", ")}</p>}
                {!!c.unbelegt && <p className="backupWarn">{c.unbelegt} Absatz/Absätze ohne Quellenangabe – bitte anhand der Unterlagen prüfen.</p>}
                {c.sources.length > 0 && (
                  <details open={c.kind === "fundstellen"}>
                    <summary>{c.kind === "fundstellen" ? "Fundstellen" : "Belegte Stellen"} ({c.sources.length})</summary>
                    <ul className="knowledgeReport">
                      {c.sources.map((s, i) => (
                        <li key={i}><b>{citation(s)}</b><br /><span className="agentExcerpt">{s.text.length > 600 ? s.text.slice(0, 600) + " …" : s.text}</span></li>
                      ))}
                    </ul>
                  </details>
                )}
                {c.kind === "luecke" && !c.internet && searchFor?.id !== c.id && (
                  <div className="backupActions">
                    <button className="secondary" onClick={() => setSearchFor({ id: c.id, query: c.question })}>Ja, Internetrecherche freigeben</button>
                  </div>
                )}
                {searchFor?.id === c.id && (
                  <div className="agentSearch">
                    <label>
                      Suchbegriff (wird an die Suchmaschine DuckDuckGo übertragen)
                      <input value={searchFor.query} onChange={(e) => setSearchFor({ id: c.id, query: e.target.value })} />
                    </label>
                    <p className="backupWarn">Bitte keine Namen, Protokollinhalte oder anderen personenbezogenen Daten in den Suchbegriff schreiben.</p>
                    <div className="backupActions">
                      <button className="primary" onClick={() => void approveSearch(c, searchFor.query)}>Suche in neuem Tab öffnen</button>
                      <button className="secondary" onClick={() => setSearchFor(null)}>Nein, nicht suchen</button>
                    </div>
                  </div>
                )}
                {c.internet && <p className="muted">Internetrecherche freigegeben am {new Date(c.internet.at).toLocaleString("de-DE")} mit dem Suchbegriff „{c.internet.query}“. Ergebnisse daraus sind externe Quellen und nicht Teil des Wissensbestands.</p>}
              </div>
            </article>
          ))}
          {busy && <p role="status">{busy}</p>}
          {draft && <p className="agentText agentDraft">{draft}</p>}
          <div ref={endRef} />
        </div>
        <form onSubmit={(e) => void ask(e)} className="agentForm">
          <label>
            Deine Frage
            <textarea value={question} onChange={(e) => setQuestion(e.target.value)} rows={3} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
          </label>
          <div className="backupActions">
            <button className="primary" type="submit" disabled={!!busy || !question.trim()}>Fragen</button>
            {busy && loaded && <button className="secondary" type="button" onClick={() => void engineApi().then((api) => api.interrupt())}>Antwort abbrechen</button>}
            {chats.length > 0 && <button className="secondary" type="button" onClick={() => void clearHistory()}>Verlauf löschen</button>}
          </div>
        </form>
      </section>
    </div>
  );
}
