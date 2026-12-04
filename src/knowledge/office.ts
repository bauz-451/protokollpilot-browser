/**
 * Excel- und PowerPoint-Dateien (Office Open XML) in Markdown umwandeln.
 * Reine Textverarbeitung der XML-Teile, ohne Browser-Abhängigkeiten; das
 * Entpacken übernimmt der Aufrufer (JSZip).
 */

type XmlParts = Record<string, string | undefined>;

function decodeXml(text: string) {
  return text
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

function attr(tag: string, name: string) {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : undefined;
}

/** Text aller <t>-Elemente (auch mit Präfix wie a:t) eines XML-Ausschnitts. */
function texts(xml: string, tag = "t") {
  const out: string[] = [];
  const re = new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(decodeXml(m[1]));
  return out;
}

function columnIndex(ref: string) {
  const letters = ref.replace(/\d+$/, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function cellText(value: string) {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

/** Liste der XML-Dateien, die für eine Excel-Datei gebraucht werden. */
export function xlsxNeededParts(fileNames: string[]) {
  return fileNames.filter((n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n));
}

export function xlsxToMarkdown(title: string, parts: XmlParts) {
  const shared: string[] = [];
  const sst = parts["xl/sharedStrings.xml"] || "";
  for (const si of sst.match(/<si>[\s\S]*?<\/si>/g) || []) shared.push(texts(si).join(""));
  const rels: Record<string, string> = {};
  for (const rel of (parts["xl/_rels/workbook.xml.rels"] || "").match(/<Relationship\b[^>]*>/g) || []) {
    const id = attr(rel, "Id"), target = attr(rel, "Target");
    if (id && target) rels[id] = "xl/" + target.replace(/^\/?xl\//, "").replace(/^\.\//, "");
  }
  const sheets: { name: string; path: string }[] = [];
  for (const tag of (parts["xl/workbook.xml"] || "").match(/<sheet\b[^>]*>/g) || []) {
    const id = attr(tag, "r:id");
    const path = id ? rels[id] : undefined;
    if (path) sheets.push({ name: attr(tag, "name") || path, path });
  }
  if (!sheets.length) {
    Object.keys(parts).filter((p) => /^xl\/worksheets\/[^/]+\.xml$/.test(p)).sort().forEach((path, i) => sheets.push({ name: `Tabelle ${i + 1}`, path }));
  }
  const sections: string[] = [];
  for (const sheet of sheets) {
    const xml = parts[sheet.path];
    if (!xml) continue;
    const rows: string[][] = [];
    for (const row of xml.match(/<row\b[\s\S]*?<\/row>/g) || []) {
      const cells: string[] = [];
      for (const cm of row.match(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g) || []) {
        const open = cm.match(/^<c\b[^>]*>/)![0];
        const ref = attr(open, "r");
        const type = attr(open, "t");
        let value = "";
        if (type === "inlineStr") value = texts(cm).join("");
        else {
          const v = cm.match(/<v>([\s\S]*?)<\/v>/);
          if (v) {
            const raw = decodeXml(v[1]);
            value = type === "s" ? shared[Number(raw)] ?? "" : type === "b" ? (raw === "1" ? "WAHR" : "FALSCH") : raw;
          }
        }
        const idx = ref ? columnIndex(ref) : cells.length;
        while (cells.length < idx) cells.push("");
        cells[idx] = cellText(value);
      }
      if (cells.some((c) => c)) rows.push(cells);
    }
    if (!rows.length) { sections.push(`## Tabelle: ${sheet.name}\n\n_(leer)_`); continue; }
    const width = Math.max(...rows.map((r) => r.length));
    const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
    sections.push(`## Tabelle: ${sheet.name}\n\n${line(rows[0])}\n| ${Array(width).fill("---").join(" | ")} |\n${rows.slice(1).map(line).join("\n")}`.trimEnd());
  }
  return `# ${title}\n\n${sections.join("\n\n") || "_(keine Tabellen gefunden)_"}\n`;
}

export function docxNeededParts(fileNames: string[]) {
  return fileNames.filter((n) => n === "word/document.xml");
}

/** Ersatzweg für Word-Dateien, die die Umwandlung mit Formatierung nicht schafft: nur Absätze und Überschriften. */
export function docxToMarkdown(title: string, parts: XmlParts) {
  const xml = parts["word/document.xml"] || "";
  const lines: string[] = [];
  for (const p of xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || []) {
    const text = texts(p.replace(/<w:tab\/>/g, "<w:t>\t</w:t>").replace(/<w:br\/>/g, "<w:t>\n</w:t>")).join("").trim();
    if (!text) continue;
    const style = p.match(/<w:pStyle w:val="([^"]+)"/)?.[1] || "";
    const level = style.match(/^(?:Heading|berschrift|Überschrift)(\d)$/i)?.[1] || style.match(/(?:Heading|berschrift)(\d)/i)?.[1];
    lines.push(level ? `${"#".repeat(Math.min(6, Number(level) + 1))} ${text}` : text);
  }
  return `# ${title}\n\n${lines.join("\n\n") || "_(kein Text gefunden)_"}\n`;
}

/** Erkennt Dateien im alten Office-Containerformat (auch verschlüsselte oder geschützte Office-Dateien). */
export function isOleContainer(head: Uint8Array) {
  return head.length >= 8 && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((b, i) => head[i] === b);
}

export function pptxNeededParts(fileNames: string[]) {
  return fileNames.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
}

export function pptxToMarkdown(title: string, parts: XmlParts) {
  const slides = Object.keys(parts)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const sections = slides.map((path, i) => {
    const paragraphs = (parts[path]!.match(/<a:p>[\s\S]*?<\/a:p>|<a:p\b[^>]*>[\s\S]*?<\/a:p>/g) || [])
      .map((p) => texts(p).join("").trim())
      .filter(Boolean);
    return `## Folie ${i + 1}\n\n${paragraphs.join("\n\n") || "_(kein Text)_"}`;
  });
  return `# ${title}\n\n${sections.join("\n\n") || "_(keine Folien gefunden)_"}\n`;
}

/** Sprache für den Codeblock nach Dateiendung (nur für die Darstellung). */
export function codeLanguage(fileName: string) {
  const ext = fileName.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
  const map: Record<string, string> = { ts: "ts", tsx: "tsx", js: "js", mjs: "js", cjs: "js", json: "json", sql: "sql", sh: "bash", css: "css", svg: "xml", xml: "xml", html: "html", htm: "html", yml: "yaml", yaml: "yaml", csv: "csv", toml: "toml", ini: "ini" };
  return map[ext] ?? "";
}

export function codeToMarkdown(title: string, fileName: string, text: string) {
  const fence = text.includes("```") ? "~~~~" : "```";
  return `# ${title}\n\nDatei: ${fileName}\n\n${fence}${codeLanguage(fileName)}\n${text.replace(/\r\n?/g, "\n").replace(/\n+$/, "")}\n${fence}\n`;
}

/** Zeichenkodierung, falls der Dateianfang nach Text aussieht (keine Nullbytes, kaum Steuerzeichen); sonst null. */
export function textEncoding(head: Uint8Array): "utf-8" | "windows-1252" | null {
  if (!head.length) return "utf-8";
  let control = 0;
  for (const b of head) {
    if (b === 0) return null;
    if (b < 9 || (b > 13 && b < 32)) control++;
  }
  if (control / head.length > 0.02) return null;
  // Am Ende des Ausschnitts kann ein mehrbytiges Zeichen abgeschnitten sein.
  for (let cut = 0; cut <= (head.length >= 8192 ? 3 : 0); cut++) {
    try { new TextDecoder("utf-8", { fatal: true }).decode(head.subarray(0, head.length - cut)); return "utf-8"; } catch { /* nächster Versuch */ }
  }
  return "windows-1252";
}
