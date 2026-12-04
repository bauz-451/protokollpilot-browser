/**
 * Wissensbestand im verschlüsselten Tresor. Jedes Dokument ist ein eigener
 * verschlüsselter Block ("wissen:dok:<id>"), die Regeldatei "wissen:regeln".
 * Die Umwandlung in Markdown geschieht vollständig im Browser.
 */
import { deleteBlobs, getDecrypted, listBlobs, putEncrypted } from "../local/vault";
import { DEFAULT_RULES, type KnowledgeDoc, pdfPagesToMarkdown, plainTextToMarkdown, titleFromFileName } from "./vault-files";
import { codeToMarkdown, docxNeededParts, docxToMarkdown, isOleContainer, pptxNeededParts, pptxToMarkdown, textEncoding, xlsxNeededParts, xlsxToMarkdown } from "./office";

const DOC_PREFIX = "wissen:dok:";
const RULES = "wissen:regeln";
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Höchstdauer ohne Fortschritt je Datei, danach wird sie als Fehler gemeldet und der Import läuft weiter. */
export const FILE_TIMEOUT_MS = 3 * 60 * 1000;

const OFFICE = ["pdf", "docx", "xlsx", "xlsm", "pptx"];
const PLAIN = ["txt", "md", "markdown"];
const IMAGES = ["png", "jpg", "jpeg", "bmp", "webp"];
const LEGACY: Record<string, string> = { doc: ".docx", xls: ".xlsx", ppt: ".pptx", odt: ".docx", ods: ".xlsx", odp: ".pptx", rtf: ".docx" };
const BINARY = ["exe", "msi", "dll", "bat", "cmd", "com", "zip", "gz", "tgz", "7z", "rar", "iso", "dmg", "mp3", "mp4", "m4a", "mov", "avi", "wav", "wmv", "mkv", "woff", "woff2", "ttf", "otf", "eot", "ico", "gif", "tif", "tiff", "heic", "wasm", "traineddata", "bin", "dat", "db", "sqlite"];

export type FileKind =
  | { kind: "office" | "plain" | "image" | "text"; encoding?: "utf-8" | "windows-1252" }
  | { kind: "skip"; reason: string };

function extension(name: string) {
  return name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
}

/** Ordnet eine Datei ein. Unbekannte Endungen werden am Inhalt erkannt (Text oder Binärdatei). */
export async function classify(file: File): Promise<FileKind> {
  const ext = extension(file.name);
  if (OFFICE.includes(ext)) return { kind: "office" };
  if (PLAIN.includes(ext)) return { kind: "plain" };
  if (IMAGES.includes(ext)) return { kind: "image" };
  if (LEGACY[ext]) return { kind: "skip", reason: `altes Dateiformat .${ext}; bitte als ${LEGACY[ext]} speichern und erneut wählen` };
  if (BINARY.includes(ext)) return { kind: "skip", reason: "kein Dokument, sondern Programm-, Archiv- oder Mediendatei" };
  const encoding = textEncoding(new Uint8Array(await file.slice(0, 8192).arrayBuffer()));
  return encoding ? { kind: "text", encoding } : { kind: "skip", reason: "kein Dokument, sondern Binärdatei" };
}

/** Pfad im gewählten Ordner (bei Einzeldateien nur der Name). */
export function filePath(file: File) {
  return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

export type ImportStatus = { status: "neu" } | { status: "vorhanden"; doc: KnowledgeDoc } | { status: "geaendert"; doc: KnowledgeDoc };

/**
 * Ist diese Datei schon im Wissensbestand?
 * - gleicher Pfad und gleiche Größe/Änderungszeit → vorhanden
 * - gleicher Pfad, aber andere Größe oder Änderungszeit → geändert
 * - gleicher Dateiname und gleiche Größe (z. B. einzeln statt im Ordner gewählt) → vorhanden
 * Ältere Einträge ohne Pfad werden über den Dateinamen erkannt.
 */
export function importStatus(docs: KnowledgeDoc[], file: File): ImportStatus {
  const path = filePath(file);
  const samePath = docs.find((d) => d.path === path);
  if (samePath) {
    const unchanged = (samePath.size === undefined || samePath.size === file.size) && (samePath.lastModified === undefined || samePath.lastModified === file.lastModified);
    return unchanged ? { status: "vorhanden", doc: samePath } : { status: "geaendert", doc: samePath };
  }
  const sameFile = docs.find((d) => d.fileName === file.name && (d.size === undefined || d.size === file.size));
  return sameFile ? { status: "vorhanden", doc: sameFile } : { status: "neu" };
}

export function findImported(docs: KnowledgeDoc[], file: File) {
  const s = importStatus(docs, file);
  return s.status === "neu" ? undefined : s.doc;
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

/* ---------- Texterkennung (Tesseract, lokal) ---------- */

let ocrWorker: Promise<any> | null = null;

function getOcrWorker() {
  if (!ocrWorker) {
    ocrWorker = (async () => {
      const { createWorker, OEM, PSM } = await import("tesseract.js");
      const worker = await createWorker("deu", OEM.LSTM_ONLY, {
        workerPath: `${import.meta.env.BASE_URL}tesseract/worker.min.js`,
        langPath: `${import.meta.env.BASE_URL}tesseract/lang/`,
        corePath: `${import.meta.env.BASE_URL}tesseract/core/tesseract-core-lstm.wasm.js`,
      });
      await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: "1" });
      return worker;
    })();
    ocrWorker.catch(() => { ocrWorker = null; });
  }
  return ocrWorker;
}

/** Gibt den Speicher der Texterkennung frei (nach einem Import). */
export async function releaseOcr() {
  const pending = ocrWorker;
  ocrWorker = null;
  if (pending) { try { await (await pending).terminate(); } catch { /* bereits beendet */ } }
}

async function recognize(image: Blob | HTMLCanvasElement) {
  const worker = await getOcrWorker();
  const { data } = await worker.recognize(image);
  return String(data?.text || "");
}

/* ---------- Formate ---------- */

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
      if (signal.cancelled) throw new Error("abgebrochen");
      progress(`Seite ${i} von ${pdf.numPages}`);
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(content.items.map((x: any) => (x.str ?? "") + (x.hasEOL ? "\n" : " ")).join(""));
      page.cleanup();
      await pause();
    }
    // Eingescannte Seiten (ohne Textebene) per Texterkennung lesen.
    const scanned = pages.map((p, i) => (p.trim().length < 20 ? i : -1)).filter((i) => i >= 0);
    let note: string | undefined;
    for (const [n, index] of scanned.entries()) {
      if (signal.cancelled) throw new Error("abgebrochen");
      progress(`Texterkennung Seite ${index + 1} (${n + 1} von ${scanned.length} eingescannten Seiten)`);
      const page = await pdf.getPage(index + 1);
      const viewport = page.getViewport({ scale: 2 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) continue;
      await page.render({ canvasContext: context, viewport, canvas }).promise;
      const text = await recognize(canvas);
      if (text.trim()) pages[index] = text;
      canvas.width = canvas.height = 0;
      page.cleanup();
    }
    if (scanned.length) note = `${scanned.length} eingescannte Seite(n) per Texterkennung gelesen – der Text kann Erkennungsfehler enthalten.`;
    return { markdown: pdfPagesToMarkdown(title, pages), note };
  } catch (e: any) {
    if (passwordAsked || e?.name === "PasswordException") throw new Error("PDF ist passwortgeschützt und kann nicht gelesen werden");
    throw e;
  } finally {
    void task.destroy();
  }
}

async function readZipParts(file: File, pick: (names: string[]) => string[]) {
  const { default: JSZip } = await import("jszip");
  let zip: InstanceType<typeof JSZip>;
  try { zip = await JSZip.loadAsync(await file.arrayBuffer()); }
  catch { throw new Error("Datei ist beschädigt oder kein gültiges Office-Dokument"); }
  const parts: Record<string, string> = {};
  for (const name of pick(Object.keys(zip.files))) parts[name] = await zip.file(name)!.async("string");
  return parts;
}

async function convert(file: File, kind: FileKind, personal: boolean, progress: Progress, signal: { cancelled: boolean }): Promise<KnowledgeDoc> {
  if (kind.kind === "skip") throw new Error(kind.reason);
  const ext = extension(file.name);
  const title = titleFromFileName(file.name);
  let markdown = "";
  let note: string | undefined;
  if (["docx", "xlsx", "xlsm", "pptx"].includes(ext) && isOleContainer(new Uint8Array(await file.slice(0, 8).arrayBuffer()))) {
    throw new Error("Die Datei ist verschlüsselt bzw. mit einem Schutz oder einer Vertraulichkeitskennzeichnung versehen, oder sie ist eine ältere Office-Datei mit neuer Endung. Bitte in Word/Excel öffnen, den Schutz entfernen und unter neuem Namen als .docx/.xlsx speichern");
  }
  if (ext === "docx") {
    progress("Word-Datei wird umgewandelt");
    const buffer = await file.arrayBuffer();
    try {
      const mammoth = await import("mammoth/mammoth.browser");
      // Bilder nicht als riesige Datenadressen einbetten, nur den Text übernehmen.
      const result = await mammoth.convertToMarkdown({ arrayBuffer: buffer }, { convertImage: mammoth.images.imgElement(() => Promise.resolve({ src: "" })) });
      markdown = plainTextToMarkdown(title, String(result.value || "").replace(/!\[[^\]]*\]\(\)/g, ""));
    } catch {
      progress("Word-Datei wird vereinfacht gelesen");
      markdown = docxToMarkdown(title, await readZipParts(file, docxNeededParts));
      note = "Nur der Text wurde übernommen (Formatierung nicht lesbar).";
    }
  } else if (ext === "pdf") {
    ({ markdown, note } = await readPdf(file, title, progress, signal));
  } else if (ext === "xlsx" || ext === "xlsm") {
    progress("Excel-Datei wird umgewandelt");
    markdown = xlsxToMarkdown(title, await readZipParts(file, xlsxNeededParts));
  } else if (ext === "pptx") {
    progress("PowerPoint-Datei wird umgewandelt");
    markdown = pptxToMarkdown(title, await readZipParts(file, pptxNeededParts));
  } else if (kind.kind === "image") {
    progress("Texterkennung im Bild");
    markdown = plainTextToMarkdown(title, await recognize(file));
    note = "Text per Texterkennung gelesen – kann Erkennungsfehler enthalten.";
  } else if (kind.kind === "plain") {
    progress("Datei wird gelesen");
    markdown = plainTextToMarkdown(title, await file.text());
  } else {
    progress("Datei wird gelesen");
    const text = new TextDecoder(kind.encoding || "utf-8").decode(await file.arrayBuffer());
    markdown = codeToMarkdown(title, file.name, text);
  }
  if (!markdown.replace(/^#.*$/gm, "").replace(/_\(kein Text erkannt\)_/g, "").trim()) note = note || "Kein Text gefunden.";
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

/** Liest eine Datei lokal ein und wandelt sie in Markdown um. Bricht ab, wenn es FILE_TIMEOUT_MS lang keinen Fortschritt gibt. */
export async function convertFile(file: File, personal: boolean, progress: Progress = () => {}, timeoutMs = FILE_TIMEOUT_MS, kind?: FileKind): Promise<KnowledgeDoc> {
  const signal = { cancelled: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail: (e: Error) => void = () => {};
  const timeout = new Promise<never>((_, reject) => { fail = reject; });
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { signal.cancelled = true; fail(new Error(`seit ${Math.round(timeoutMs / 60000)} Minuten kein Fortschritt. Liegt die Datei nur online (Google Drive), bitte zuerst „Offline verfügbar machen“.`)); }, timeoutMs);
  };
  arm();
  try {
    const resolved = kind ?? (await classify(file));
    return await Promise.race([convert(file, resolved, personal, (text) => { arm(); progress(text); }, signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
