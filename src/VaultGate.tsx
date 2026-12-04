import { useEffect, useRef, useState, type ReactNode } from "react";
import { MIN_PASSPHRASE_LENGTH, createVault, exportVault, importVault, lockVault, unlockVault, vaultExists } from "./local/vault";
import { flushLocalBackend, installFetchBridge, registerServiceWorker, startLocalBackend, stopLocalBackend } from "./local/api";

const AUTO_LOCK_MS = 15 * 60 * 1000;
const LAST_BACKUP_KEY = "protokollpilot-letzte-sicherung";
type State = "loading" | "unsupported" | "other-tab" | "setup" | "locked" | "open";

export const LOCK_EVENT = "protokollpilot:lock";
/** Lange Hintergrundarbeiten (z. B. Einlesen von Unterlagen) melden sich hiermit als Aktivität, damit die automatische Sperre nicht mitten hinein greift. */
export const ACTIVITY_EVENT = "protokollpilot:aktiv";

/** Sperrt die App: Stand sichern, Schlüssel verwerfen, Seite neu laden (leert den Arbeitsspeicher). */
export async function lockNow() {
  try { await flushLocalBackend(); } finally {
    stopLocalBackend();
    lockVault();
    location.reload();
  }
}

export function VaultGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>("loading");
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!window.isSecureContext || !crypto.subtle || !("indexedDB" in window) || !("serviceWorker" in navigator) || !navigator.locks) {
        setState("unsupported");
        return;
      }
      const lock = await new Promise<boolean>((resolve) => {
        navigator.locks.request("protokollpilot-tresor", { ifAvailable: true }, (held) => {
          resolve(Boolean(held));
          // Die Sperre bleibt bestehen, solange dieser Tab offen ist.
          return held ? new Promise<void>(() => {}) : undefined;
        });
      });
      if (!lock) { if (!cancelled) setState("other-tab"); return; }
      if (!(await registerServiceWorker())) return;
      installFetchBridge();
      if (!cancelled) setState((await vaultExists()) ? "locked" : "setup");
    })().catch((error) => { setProblem(String(error?.message || error)); setState("unsupported"); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (state !== "open") return;
    let timer = setTimeout(lockNow, AUTO_LOCK_MS);
    const reset = () => { clearTimeout(timer); timer = setTimeout(lockNow, AUTO_LOCK_MS); };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    events.forEach((name) => window.addEventListener(name, reset, { passive: true }));
    window.addEventListener(ACTIVITY_EVENT, reset);
    const onHidden = () => { if (document.visibilityState === "hidden") void flushLocalBackend(); };
    const onLock = () => void lockNow();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onHidden);
    window.addEventListener(LOCK_EVENT, onLock);
    return () => {
      clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, reset));
      window.removeEventListener(ACTIVITY_EVENT, reset);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onHidden);
      window.removeEventListener(LOCK_EVENT, onLock);
    };
  }, [state]);

  async function opened() {
    await startLocalBackend();
    setState("open");
  }

  if (state === "open") return <>{children}</>;
  return (
    <main className="lockShell">
      <section className="lockCard">
        <div className="brandMark">PP</div>
        <p className="eyebrow">ProtokollPilot · Betriebsrat</p>
        {state === "loading" && <><h1>Tresor wird geprüft …</h1><p className="muted">Die App startet vollständig in diesem Browser.</p></>}
        {state === "unsupported" && <>
          <h1>Dieser Browser wird nicht unterstützt</h1>
          <p className="muted">Bitte eine aktuelle Version von Microsoft Edge oder Google Chrome verwenden und die App über HTTPS öffnen. Private Fenster sind nicht geeignet, weil dort nichts dauerhaft gespeichert wird.</p>
          {problem && <p className="muted">Technischer Hinweis: {problem}</p>}
        </>}
        {state === "other-tab" && <>
          <h1>Die App ist bereits geöffnet</h1>
          <p className="muted">ProtokollPilot darf nur in einem Tab gleichzeitig laufen, damit sich Speicherstände nicht gegenseitig überschreiben. Bitte den anderen Tab verwenden oder schließen und diese Seite neu laden.</p>
        </>}
        {state === "setup" && <SetupForm onOpened={opened} />}
        {state === "locked" && <UnlockForm onOpened={opened} />}
        <div className="privacyRow">
          <span>✓ Inhalte bleiben in diesem Browser</span>
          <span>✓ AES-256 verschlüsselt</span>
          <span>✓ Keine Übertragung an Dritte</span>
        </div>
      </section>
    </main>
  );
}

function UnlockForm({ onOpened }: { onOpened: () => Promise<void> }) {
  const [passphrase, setPassphrase] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    try { await unlockVault(passphrase); setPassphrase(""); await onOpened(); }
    catch (e: any) { setError(e?.message || "Entsperren fehlgeschlagen."); setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="vaultForm">
      <h1>Tresor entsperren</h1>
      <p className="muted">Gib deine Passphrase ein. Nach 15 Minuten ohne Eingabe sperrt sich die App automatisch.</p>
      <label>Passphrase<input ref={input} type="password" autoComplete="current-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} required /></label>
      {error && <p className="vaultError" role="alert">{error}</p>}
      <button className="primary full" disabled={busy || !passphrase}>{busy ? "Wird entschlüsselt …" : "Entsperren"}</button>
    </form>
  );
}

function SetupForm({ onOpened }: { onOpened: () => Promise<void> }) {
  const [mode, setMode] = useState<"new" | "restore">("new");
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (mode === "new") {
      if (passphrase.length < MIN_PASSPHRASE_LENGTH) return setError(`Bitte mindestens ${MIN_PASSPHRASE_LENGTH} Zeichen verwenden.`);
      if (passphrase !== repeat) return setError("Die beiden Eingaben stimmen nicht überein.");
    } else if (!file) return setError("Bitte eine Sicherungsdatei auswählen.");
    setBusy(true);
    try {
      if (mode === "new") await createVault(passphrase);
      else await importVault(await file!.text(), passphrase);
      setPassphrase(""); setRepeat("");
      await onOpened();
    } catch (e: any) { setError(e?.message || "Das hat nicht geklappt."); setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="vaultForm">
      <h1>{mode === "new" ? "Tresor einrichten" : "Sicherung einspielen"}</h1>
      {mode === "new" ? (
        <p className="muted">Alle Protokolle werden mit dieser Passphrase verschlüsselt. Sie wird nirgends gespeichert. <b>Wer sie vergisst, kann die Daten nicht mehr öffnen</b>; es gibt keine Wiederherstellung durch Dritte.</p>
      ) : (
        <p className="muted">Wähle eine ProtokollPilot-Sicherung und gib die Passphrase ein, mit der sie erstellt wurde.</p>
      )}
      {mode === "restore" && <label>Sicherungsdatei<input type="file" accept=".ppsicherung,application/json" onChange={(e) => setFile(e.target.files?.[0] || null)} /></label>}
      <label>Passphrase<input type="password" autoComplete={mode === "new" ? "new-password" : "current-password"} value={passphrase} onChange={(e) => setPassphrase(e.target.value)} required /></label>
      {mode === "new" && <label>Passphrase wiederholen<input type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required /></label>}
      {error && <p className="vaultError" role="alert">{error}</p>}
      <button className="primary full" disabled={busy}>{busy ? "Bitte warten …" : mode === "new" ? "Tresor anlegen" : "Sicherung einspielen"}</button>
      <button type="button" className="linkButton" onClick={() => { setMode(mode === "new" ? "restore" : "new"); setError(""); }}>
        {mode === "new" ? "Stattdessen eine vorhandene Sicherung einspielen" : "Stattdessen einen neuen Tresor anlegen"}
      </button>
    </form>
  );
}

/** Bereich im Datenschutz-Reiter: Sicherung und Sperre. */
export function VaultPanel() {
  const [last, setLast] = useState<string | null>(() => { try { return localStorage.getItem(LAST_BACKUP_KEY); } catch { return null; } });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const overdue = !last || Date.now() - Date.parse(last) > 7 * 24 * 3600 * 1000;
  async function download() {
    setBusy(true); setMessage("");
    try {
      await flushLocalBackend();
      const data = await exportVault();
      const stamp = new Date().toISOString().slice(0, 10);
      const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `ProtokollPilot-Sicherung-${stamp}.ppsicherung`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      const now = new Date().toISOString();
      try { localStorage.setItem(LAST_BACKUP_KEY, now); } catch { /* nur Komfort */ }
      setLast(now);
      setMessage("Sicherung erstellt. Die Datei ist verschlüsselt und nur mit deiner Passphrase lesbar.");
    } catch (e: any) { setMessage(e?.message || "Sicherung fehlgeschlagen."); }
    finally { setBusy(false); }
  }
  return (
    <div className="backupPanel">
      <div>
        <b>Verschlüsselte Gesamtsicherung</b>
        <p>Alle Protokolle, Versionen und Anlagen liegen nur in diesem Browser. Werden die Browserdaten gelöscht, sind sie ohne Sicherung verloren.</p>
        <p className={overdue ? "backupWarn" : ""}>{last ? `Letzte Sicherung: ${new Date(last).toLocaleString("de-DE")}` : "Noch keine Sicherung erstellt."}{overdue ? " Bitte jetzt sichern." : ""}</p>
        {message && <p role="status">{message}</p>}
      </div>
      <div className="backupActions">
        <button className="primary" onClick={download} disabled={busy}>{busy ? "Wird erstellt …" : "Sicherung herunterladen"}</button>
        <button className="secondary" onClick={() => void lockNow()}>Jetzt sperren</button>
      </div>
    </div>
  );
}
