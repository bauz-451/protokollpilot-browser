"use client";
import {useEffect, useRef, useState} from "react";
import {decryptFileContent, encryptFileContent} from "../src/local/vault";

export const ENCRYPTED_FORMAT = "protokollpilot-ordnersicherung-verschluesselt";
const CONTEXT = "ordnersicherung";

/** Verschlüsselt die Sicherung mit dem Tresorschlüssel; nur Format, Version und Erstellzeit bleiben lesbar. */
export async function encryptFolderBackup(json: string) {
  const sealed = await encryptFileContent(json, CONTEXT);
  return JSON.stringify({format:ENCRYPTED_FORMAT,version:1,createdAt:new Date().toISOString(),...sealed});
}

/** Öffnet eine verschlüsselte Sicherungsdatei; liefert die ursprüngliche JSON-Sicherung. */
export async function decryptFolderBackup(text: string, passphrase?: string) {
  let data: any;
  try {data=JSON.parse(text);} catch {throw new Error("Die Datei ist keine ProtokollPilot-Sicherung.");}
  if (data?.format === "protokollpilot-backup") return text;
  if (data?.format !== ENCRYPTED_FORMAT || data.version !== 1 || !data.vault?.salt || typeof data.data !== "string") throw new Error("Die Datei ist keine verschlüsselte ProtokollPilot-Sicherung.");
  return decryptFileContent(data, CONTEXT, passphrase);
}

type Attachment = {id:string;url:string;name:string;type:string;size:number};
type BackupSession = {id:string;date:string;attachments:Attachment[];agenda:{attachments?:Attachment[]}[]};
type Directory = {
  name:string;
  getFileHandle(name:string, options:{create:true}):Promise<{
    createWritable():Promise<{write(data:string):Promise<void>;close():Promise<void>;abort():Promise<void>}>;
  }>;
};

export async function buildFolderBackup(session: BackupSession, readFile: (attachment:Attachment)=>Promise<string>) {
  const snapshot = JSON.parse(JSON.stringify(session)) as BackupSession;
  const attachments = [...snapshot.attachments,...snapshot.agenda.flatMap(top=>top.attachments || [])];
  const files: Record<string,{name:string;type:string;encoding:string;data:string}> = {};
  for (const attachment of attachments) {
    if (files[attachment.url]) continue;
    files[attachment.url] = {name:attachment.name,type:attachment.type,encoding:"base64",data:await readFile(attachment)};
  }
  return JSON.stringify({format:"protokollpilot-backup",version:1,createdAt:new Date().toISOString(),session:snapshot,files},null,2);
}

export async function writeFolderBackup(directory:Directory, session:BackupSession, data:string) {
  const stamp = new Date().toISOString().replace(/[:.]/g,"-");
  const name = `Protokoll-${session.date}-${stamp}-${crypto.randomUUID()}.ppsicherung.json`;
  const file = await directory.getFileHandle(name,{create:true});
  const stream = await file.createWritable();
  try {await stream.write(data);await stream.close();}
  catch(error) {try {await stream.abort();} catch {} throw error;}
  return name;
}

export function useFolderBackup(getSession:()=>BackupSession|null) {
  const current = useRef(getSession); current.current=getSession;
  const directory = useRef<Directory|null>(null);
  const running = useRef(false);
  const enabledRef = useRef(false);
  const cache = useRef(new Map<string,string>());
  const cacheSession = useRef("");
  const [enabled,setEnabled] = useState(false);
  const [busy,setBusy] = useState(false);
  const [folder,setFolder] = useState("");
  const [status,setStatus] = useState("Noch kein Sicherungsordner ausgewählt.");
  const [lastFile,setLastFile] = useState("");
  const [supported,setSupported] = useState(false);
  const [openFile,setOpenFile] = useState<File|null>(null);
  const [openPass,setOpenPass] = useState("");
  const [openStatus,setOpenStatus] = useState("");

  async function openBackupFile() {
    if (!openFile) return;
    setOpenStatus("Datei wird entschlüsselt …");
    try {
      const plain = await decryptFolderBackup(await openFile.text(), openPass || undefined);
      const url = URL.createObjectURL(new Blob([plain],{type:"application/json"}));
      const a = document.createElement("a");
      a.href=url;a.download=openFile.name.replace(/\.ppsicherung\.json$|\.json$/,"")+"-entschluesselt.json";
      document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setOpenPass("");
      setOpenStatus("Entschlüsselt. Die heruntergeladene Datei ist unverschlüsselt – bitte nach Gebrauch löschen.");
    } catch(error) {
      setOpenStatus(error instanceof Error ? error.message : "Die Datei konnte nicht geöffnet werden.");
    }
  }

  async function backup() {
    if (!enabledRef.current || !directory.current || running.current) return;
    const session = current.current();
    if (!session) {setStatus("Pausiert – öffne oder starte eine Sitzung.");return;}
    running.current=true;setBusy(true);
    try {
      setStatus("Sicherungsdatei wird erstellt …");
      if (cacheSession.current !== session.id) {cache.current.clear();cacheSession.current=session.id;}
      const data = await buildFolderBackup(session,async attachment=>{
        const existing = cache.current.get(attachment.url);
        if (existing !== undefined) return existing;
        const response = await fetch(attachment.url,{credentials:"same-origin"});
        if (!response.ok) throw new Error(`Anlage „${attachment.name}“ konnte nicht gesichert werden. Neuer Versuch in einer Minute.`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = "";
        for(let offset=0;offset<bytes.length;offset+=32768) binary+=String.fromCharCode(...bytes.subarray(offset,offset+32768));
        const encoded = btoa(binary);cache.current.set(attachment.url,encoded);return encoded;
      });
      if (!enabledRef.current || current.current()?.id !== session.id) {setStatus("Sitzung gewechselt – Sicherung beim nächsten Intervall.");return;}
      const name = await writeFolderBackup(directory.current,session,await encryptFolderBackup(data));
      setLastFile(name);
      setStatus("Datei gesichert um " + new Date().toLocaleTimeString("de-DE"));
    } catch(error) {
      setStatus(error instanceof Error ? "Sicherung fehlgeschlagen: " + error.message : "Sicherung fehlgeschlagen. Bitte Ordnerzugriff prüfen.");
    } finally {running.current=false;setBusy(false);}
  }
  async function chooseFolder() {
    if (running.current) return;
    const picker = (window as unknown as {showDirectoryPicker?:(options:{mode:"readwrite";id:string})=>Promise<Directory>}).showDirectoryPicker;
    if (!picker) {setStatus("Bitte diese Funktion in Microsoft Edge oder Google Chrome am Computer öffnen.");return;}
    try {
      const selected = await picker.call(window,{mode:"readwrite",id:"protokollpilot-backup"});
      directory.current=selected;setFolder(selected.name);
      enabledRef.current=true;setEnabled(true);setLastFile("");
      await backup();
    } catch(error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setStatus("Der Ordner konnte nicht freigegeben werden. Öffne die Site direkt in Edge oder Chrome und wähle den Ordner erneut.");
    }
  }
  useEffect(()=>{
    setSupported("showDirectoryPicker" in window);
    const timer=window.setInterval(()=>void backup(),60000);
    return ()=>{window.clearInterval(timer);enabledRef.current=false;};
  },[]);
  return <section className="folderBackup">
    <h3>Automatische Sicherungsdateien</h3>
    <p>Erstellt jede Minute eine neue JSON-Datei der geöffneten Sitzung – mit Protokoll, Notizen, Beschlüssen und eingebetteten Anlagen. Die erste Sicherung startet sofort.</p>
    <p>Die Site muss geöffnet bleiben. Im Hintergrund oder im Energiesparmodus können Sicherungen später erfolgen. Nach dem Neuladen bitte den Ordner erneut freigeben.</p>
    <p>Die Dateien sind mit deinem Tresor verschlüsselt (AES-256-GCM) und lassen sich nur mit deiner Passphrase öffnen. Dateien in diesem Ordner bleiben auch erhalten, wenn du das Protokoll in der App löschst.</p>
    {folder && <p><b>Ordner:</b> {folder} · {enabled ? "Automatische Sicherung eingeschaltet" : "Gestoppt"}</p>}
    <div className="folderBackupActions">
      <button className="primary" onClick={()=>void chooseFolder()} disabled={busy || !supported}>{folder ? "Ordner wählen / Sicherung starten" : "Ordner auswählen und starten"}</button>
      {enabled && <button disabled={busy} onClick={()=>{enabledRef.current=false;setEnabled(false);cache.current.clear();setStatus("Automatische Dateisicherung gestoppt.");}}>Stoppen</button>}
    </div>
    {!supported && <p>Die Ordnerauswahl benötigt Microsoft Edge oder Google Chrome am Computer.</p>}
    <p role="status">{status}</p>
    {lastFile && <small className="backupFilename">Letzte Datei: {lastFile}</small>}
    <details className="folderBackupOpen">
      <summary>Sicherungsdatei öffnen</summary>
      <p>Entschlüsselt eine Sicherungsdatei aus dem Ordner und lädt sie als lesbare JSON-Datei herunter. Die Passphrase ist nur nötig, wenn die Datei aus einem anderen Tresor stammt.</p>
      <label>Sicherungsdatei<input type="file" accept=".json,application/json" onChange={e=>{setOpenFile(e.target.files?.[0] || null);setOpenStatus("");}} /></label>
      <label>Passphrase (optional)<input type="password" autoComplete="off" value={openPass} onChange={e=>setOpenPass(e.target.value)} /></label>
      <button disabled={!openFile} onClick={()=>void openBackupFile()}>Entschlüsseln und herunterladen</button>
      {openStatus && <p role="status">{openStatus}</p>}
    </details>
  </section>;
}
