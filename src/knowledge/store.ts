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

/** Liest eine Datei lokal ein und wandelt sie in Markdown um. */
export async function convertFile(file: File, personal: boolean): Promise<KnowledgeDoc> {
  const lower = file.name.toLowerCase();
  const title = titleFromFileName(file.name);
  let markdown = "";
  let note: string | undefined;
  if (lower.endsWith(".docx")) {
    const mammoth = await import("mammoth/mammoth.browser");
    const result = await mammoth.convertToMarkdown({ arrayBuffer: await file.arrayBuffer() });
    markdown = plainTextToMarkdown(title, String(result.value || ""));
  } else if (lower.endsWith(".pdf")) {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const content = await (await pdf.getPage(i)).getTextContent();
      pages.push(content.items.map((x: any) => (x.str ?? "") + (x.hasEOL ? "\n" : " ")).join(""));
    }
    markdown = pdfPagesToMarkdown(title, pages);
    const empty = pages.filter((p) => p.trim().length < 20).length;
    if (pages.length && empty / pages.length > 0.5) note = "Kaum Text gefunden. Vermutlich ein eingescanntes Dokument; der Inhalt fehlt im Wissensbestand.";
  } else if (lower.endsWith(".txt") || lower.endsWith(".md")) {
    markdown = plainTextToMarkdown(title, await file.text());
  } else {
    throw new Error(`Format nicht unterstützt (${file.name}). Möglich sind PDF, Word (.docx), Text und Markdown.`);
  }
  return {
    id: crypto.randomUUID(),
    title,
    fileName: file.name,
    importedAt: new Date().toISOString(),
    markdown,
    personal,
    agentRelease: !personal,
    note,
  };
}
