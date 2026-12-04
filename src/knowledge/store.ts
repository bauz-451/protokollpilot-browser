/**
 * Wissensbestand im verschlüsselten Tresor. Jedes Dokument ist ein eigener
 * verschlüsselter Block ("wissen:dok:<id>"), die Regeldatei "wissen:regeln".
 * Die Umwandlung in Markdown geschieht vollständig im Browser.
 */
import { deleteBlobs, getDecrypted, listBlobs, putEncrypted } from "../local/vault";
import { DEFAULT_RULES, type KnowledgeDoc, pdfPagesToMarkdown, plainTextToMarkdown, titleFromFileName } from "./vault-files";

const DOC_PREFIX = "wissen:dok:";
const RULES = "wissen:regeln";
const enc = new TextEncoder();
const dec = new TextDecoder();

export const SUPPORTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"];
/** Höchstdauer je Datei, danach wird sie als Fehler gemeldet und der Import läuft weiter. */
export const FILE_TIMEOUT_MS = 3 * 60 * 1000;

export function isSupported(name: string) {
  const lower = name.toLowerCase();
  return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Pfad im gewählten Ordner (bei Einzeldateien nur der Name). */
export function filePath(file: File) {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

/** Ist diese Datei schon im Wissensbestand? Ältere Einträge ohne Pfad werden über den Namen erkannt. */
export function findImported(docs: KnowledgeDoc[], file: File) {
  const path = filePath(file);
  return docs.find((d) => (d.path ? d.path === path || (d.fileName === file.name && d.size === file.size) : d.fileName === file.name));
}

export async function listDocs(): Promise<KnowledgeDoc[]> {
  const names = await listBlobs(DOC_PREFIX);
  const docs: KnowledgeDoc[] = [];
  for (const name of names) {
    const raw = await getDecrypted(name);
    if (raw) docs.push(JSON.parse(dec.decode(raw)));
  }
  return docs.sort((a, b) => a.title.localeCompare(b.title, "de"));
}

export async function saveDoc(doc: KnowledgeDoc) {
  await putEncrypted(DOC_PREFIX + doc.id, enc.encode(JSON.stringify(doc)));
}

export async function deleteDoc(id: string) {
  await deleteBlobs([DOC_PREFIX + id]);
}

export async function loadRules() {
  const raw = await getDecrypted(RULES);
  return raw ? dec.decode(raw) : DEFAULT_RULES;
}

export async function saveRules(text: string) {
  await putEncrypted(RULES, enc.encode(text));
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

type Progress = (text: string) => void;

async function readPdf(file: File, title: string, progress: Progress, signal: { cancelled: boolean }) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();
  progress("Datei wird gelesen");
  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  // Ohne diesen Handler kann ein passwortgeschütztes PDF endlos warten.
  let passwordAsked = false;
  task.onPassword = () => { passwordAsked = true; void task.destroy(); };
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      if (signal.cancelled) throw new Error("Zeitlimit überschritten");
      progress(`Seite ${i} von ${pdf.numPages}`);
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((x: any) => (x.str ?? "") + (x.hasEOL ? "\n" : " ")).join(""));
      page.cleanup();
      await pause();
    }
    const empty = pages.filter((p) => p.trim().length < 20).length;
    const note = pages.length && empty / pages.length > 0.5 ? "Kaum Text gefunden. Vermutlich ein eingescanntes Dokument; der Inhalt fehlt im Wissensbestand." : undefined;
    return { markdown: pdfPagesToMarkdown(title, pages), note };
  } catch (e: any) {
    if (passwordAsked || e?.name === "PasswordException") throw new Error("PDF ist passwortgeschützt und kann nicht gelesen werden");
    throw e;
  } finally {
    void task.destroy();
  }
}

async function convert(file: File, personal: boolean, progress: Progress, signal: { cancelled: boolean }): Promise<KnowledgeDoc> {
  const lower = file.name.toLowerCase();
  const title = titleFromFileName(file.name);
  let markdown = "";
  let note: string | undefined;
  if (lower.endsWith(".docx")) {
    progress("Word-Datei wird umgewandelt");
    const mammoth = await import("mammoth/mammoth.browser");
    const result = await mammoth.convertToMarkdown({ arrayBuffer: await file.arrayBuffer() });
    markdown = plainTextToMarkdown(title, String(result.value || ""));
  } else if (lower.endsWith(".pdf")) {
    ({ markdown, note } = await readPdf(file, title, progress, signal));
  } else if (lower.endsWith(".txt") || lower.endsWith(".md")) {
    progress("Datei wird gelesen");
    markdown = plainTextToMarkdown(title, await file.text());
  } else {
    throw new Error("Format nicht unterstützt. Möglich sind PDF, Word (.docx), Text und Markdown.");
  }
  if (!markdown.replace(/^#.*$/gm, "").trim()) note = note || "Kein Text gefunden.";
  return {
    id: crypto.randomUUID(),
    title,
    fileName: file.name,
    path: filePath(file),
    size: file.size,
    lastModified: file.lastModified,
    importedAt: new Date().toISOString(),
    markdown,
    personal,
    agentRelease: !personal,
    note,
  };
}

/** Liest eine Datei lokal ein und wandelt sie in Markdown um – mit Zeitlimit, damit der Import nie hängen bleibt. */
export async function convertFile(file: File, personal: boolean, progress: Progress = () => {}, timeoutMs = FILE_TIMEOUT_MS): Promise<KnowledgeDoc> {
  const signal = { cancelled: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { signal.cancelled = true; reject(new Error(`Zeitlimit von ${Math.round(timeoutMs / 60000)} Minuten überschritten. Liegt die Datei nur online (Google Drive), bitte zuerst „Offline verfügbar machen“.`)); }, timeoutMs);
  });
  try {
    return await Promise.race([convert(file, personal, progress, signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
