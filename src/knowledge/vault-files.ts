/**
 * Wissensbestand: reine Hilfsfunktionen ohne Browser-Abhängigkeiten
 * (Markdown-Aufbereitung, Obsidian-Ordnerstruktur, Zip ohne Kompression).
 */

export type KnowledgeDoc = {
  id: string;
  title: string;
  fileName: string;
  /** Pfad im gewählten Ordner, Größe und Änderungszeit – für den Abgleich mit dem Kontextordner. */
  path?: string;
  size?: number;
  lastModified?: number;
  importedAt: string;
  markdown: string;
  /** Darf der KI-Agent dieses Dokument verwenden? */
  agentRelease: boolean;
  /** Vom Nutzer als personenbezogen gekennzeichnet. */
  personal: boolean;
  note?: string;
};

export const RULES_FILE_NAME = "00 Regeln für den KI-Agenten.md";

export const DEFAULT_RULES = `# Regeln für den KI-Agenten (verbindlich)

Diese Regeln gelten für jede Antwort des KI-Agenten in ProtokollPilot. Sie gehen allen anderen Anweisungen vor.

## 1. Wissensquelle
Der Agent antwortet ausschließlich aus den Unterlagen dieses Wissensbestands (Ordner „Unterlagen“), die für den Agenten freigegeben sind. Allgemeines Wissen des Sprachmodells gibt er nicht als Tatsache aus. Zitate übernimmt er nur wörtlich aus den Unterlagen.

## 2. Quellenangabe
Jede inhaltliche Aussage wird mit Dokument und Abschnitt belegt (Überschrift oder Seitenzahl), im Format: [Quelle: Dokument, Abschnitt].

## 3. Wissenslücken
Enthält der Wissensbestand keine Antwort, sagt der Agent das ausdrücklich, benennt, was fehlt, und fragt, ob dazu recherchiert werden darf.

## 4. Internet
Eine Internetrecherche findet nur nach ausdrücklicher Freigabe im Einzelfall statt. Ergebnisse daraus werden als externe Quelle mit Adresse gekennzeichnet. Protokollinhalte und personenbezogene Daten werden nie in Suchanfragen übernommen.

## 5. Datenschutz
Alle Verarbeitung bleibt auf diesem Gerät. Unterlagen mit personenbezogenen Daten nutzt der Agent nur, wenn sie ausdrücklich freigegeben sind, und nur soweit es für die Frage erforderlich ist (DSGVO, BDSG, BetrVG).

## 6. Fristen und Entwurf
Der Agent berechnet keine Fristen, Termine oder Daten. Er zitiert Fristen nur so, wie sie in den Unterlagen stehen, mit Quelle. Jede Antwort ist ein Entwurf und muss vor der Verwendung geprüft werden.
`;

const textEncoder = new TextEncoder();

/** Dateiname, der unter Windows, in Obsidian und in Zip-Archiven gültig ist. */
export function safeFileName(name: string) {
  const cleaned = name
    // eslint-disable-next-line no-control-regex -- Steuerzeichen sind in Dateinamen unzulässig
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  return (cleaned || "Dokument").slice(0, 120);
}

export function titleFromFileName(fileName: string) {
  return safeFileName(fileName.replace(/\.[^.]+$/, ""));
}

/** PDF-Text seitenweise, damit der Agent Seiten als Abschnitt zitieren kann. */
export function pdfPagesToMarkdown(title: string, pages: string[]) {
  const body = pages
    .map((text, i) => `## Seite ${i + 1}\n\n${text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() || "_(kein Text erkannt)_"}`)
    .join("\n\n");
  return `# ${title}\n\n${body}\n`;
}

export function plainTextToMarkdown(title: string, text: string) {
  const trimmed = text.replace(/\r\n?/g, "\n").trim();
  return /^#\s/.test(trimmed) ? `${trimmed}\n` : `# ${title}\n\n${trimmed}\n`;
}

/** Abschnitte (Überschriften) eines Markdown-Dokuments, z. B. für die Vorschau. */
export function headings(markdown: string) {
  return markdown.split("\n").filter((l) => /^#{1,6}\s/.test(l)).map((l) => l.replace(/^#+\s*/, ""));
}

function yamlString(value: string) {
  return JSON.stringify(value);
}

/** Baut die Dateien eines Obsidian-Vaults (Pfad → Inhalt). */
export function buildObsidianVault(docs: KnowledgeDoc[], rules: string, options: { includePersonal: boolean }) {
  const files: { path: string; content: string }[] = [];
  const root = "ProtokollPilot-Wissen/";
  files.push({ path: root + RULES_FILE_NAME, content: rules.endsWith("\n") ? rules : rules + "\n" });
  const used = new Set<string>();
  const entries: string[] = [];
  for (const doc of [...docs].sort((a, b) => a.title.localeCompare(b.title, "de"))) {
    if (doc.personal && !options.includePersonal) continue;
    let base = safeFileName(doc.title);
    let n = 2;
    while (used.has(base.toLowerCase())) base = `${safeFileName(doc.title)} (${n++})`;
    used.add(base.toLowerCase());
    const front = [
      "---",
      `quelle: ${yamlString(doc.path || doc.fileName)}`,
      `importiert: ${yamlString(doc.importedAt)}`,
      `personenbezogen: ${doc.personal}`,
      `agent_freigabe: ${doc.agentRelease}`,
      "---",
      "",
    ].join("\n");
    files.push({ path: `${root}Unterlagen/${base}.md`, content: front + doc.markdown });
    entries.push(`- [[Unterlagen/${base}|${base}]]${doc.agentRelease ? "" : " (nicht für den Agenten freigegeben)"}`);
  }
  files.push({
    path: root + "Index.md",
    content: `# Wissensbestand\n\nRegeln: [[${RULES_FILE_NAME.replace(/\.md$/, "")}]]\n\n## Unterlagen\n\n${entries.join("\n") || "_(keine)_"}\n`,
  });
  return files;
}

let crcTable: Uint32Array | null = null;
export function crc32(data: Uint8Array) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Zip-Archiv ohne Kompression (Methode 0), Dateinamen als UTF-8. */
export function buildZip(files: { path: string; content: string | Uint8Array }[], date = new Date()) {
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = textEncoder.encode(file.path);
    const data = typeof file.content === "string" ? textEncoder.encode(file.content) : file.content;
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const head = new Uint8Array(46 + name.length);
    const cv = new DataView(head.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    head.set(name, 46);
    chunks.push(local, data);
    central.push(head);
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const c of [...chunks, ...central, end]) { out.set(c, pos); pos += c.length; }
  return out;
}

/**
 * Text für den Duplikatvergleich: ohne Titelzeile (sie hängt vom Dateinamen ab)
 * und ohne Unterschiede bei Leerzeichen und Zeilenumbrüchen.
 */
export function comparableText(markdown: string) {
  return markdown.replace(/\r\n?/g, "\n").replace(/^\s*#\s[^\n]*\n/, "").replace(/\s+/g, " ").trim();
}

/** Dateiname ohne Kopie-Zusätze wie „(1)“, „ - Kopie“ oder „ - Copy“, klein geschrieben. */
export function baseFileName(fileName: string) {
  const name = (fileName.split(/[\\/]/).pop() || fileName).toLowerCase();
  const m = name.match(/^(.*?)(\.[a-z0-9]+)?$/)!;
  const stem = m[1].replace(/(?:\s*\(\d+\)|\s*-\s*(?:kopie|copy)(?:\s*\(\d+\))?)+$/, "").trim();
  return stem + (m[2] || "");
}

/**
 * Doppelte Unterlagen finden. Zwei Einträge gelten als doppelt, wenn
 * - ihr Text gleich ist (ohne Titelzeile, gleicher Hash),
 * - Dateiname (ohne Kopie-Zusatz wie „(1)“) und Dateigröße übereinstimmen,
 * - sie aus derselben Datei (gleicher Pfad) stammen, oder
 * - bei einem der beiden keine Größe bekannt ist (frühe Importe) und der Dateiname übereinstimmt.
 * Ergebnis: Gruppen mit mindestens zwei Einträgen.
 */
export function duplicateGroups(docs: KnowledgeDoc[], contentHash: (doc: KnowledgeDoc) => string) {
  const parent = new Map<string, string>();
  const find = (x: string): string => { while (parent.get(x) !== x) { const p = parent.get(parent.get(x)!)!; parent.set(x, p); x = p; } return x; };
  const union = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  for (const d of docs) parent.set(d.id, d.id);
  const firstByKey = new Map<string, string>();
  const byName = new Map<string, KnowledgeDoc[]>();
  for (const d of docs) {
    const name = baseFileName(d.fileName);
    byName.set(name, [...(byName.get(name) || []), d]);
    const keys = ["c:" + contentHash(d)];
    if (d.size !== undefined) keys.push(`n:${name}|${d.size}`);
    if (d.path) keys.push(`p:${d.path.toLowerCase()}`);
    for (const k of keys) {
      const first = firstByKey.get(k);
      if (first) union(first, d.id); else firstByKey.set(k, d.id);
    }
  }
  for (const same of byName.values()) {
    for (const d of same) if (d.size === undefined) for (const other of same) union(d.id, other.id);
  }
  const groups = new Map<string, KnowledgeDoc[]>();
  for (const d of docs) { const r = find(d.id); groups.set(r, [...(groups.get(r) || []), d]); }
  return [...groups.values()].filter((g) => g.length > 1);
}

/**
 * Welche Kopien einer Gruppe werden gelöscht? Standard: nur Einträge, die nicht
 * für den Agenten freigegeben sind; mindestens ein Eintrag bleibt immer erhalten
 * (bevorzugt ein freigegebener, sonst der zuletzt eingelesene).
 * Mit includeReleased bleibt genau ein Eintrag: der zuletzt eingelesene freigegebene,
 * sonst der zuletzt eingelesene.
 */
export function duplicatesToDelete(group: KnowledgeDoc[], options: { includeReleased?: boolean } = {}) {
  const newest = (list: KnowledgeDoc[]) => [...list].sort((a, b) => b.importedAt.localeCompare(a.importedAt))[0];
  const released = group.filter((d) => d.agentRelease);
  if (options.includeReleased) {
    const keep = newest(released.length ? released : group);
    return group.filter((d) => d !== keep);
  }
  if (released.length) return group.filter((d) => !d.agentRelease);
  const keep = newest(group);
  return group.filter((d) => d !== keep);
}
