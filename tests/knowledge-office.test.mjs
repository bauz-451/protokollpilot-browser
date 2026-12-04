import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import JSZip from "jszip";

const src = readFileSync(new URL("../src/knowledge/office.ts", import.meta.url), "utf8");
const file = join(mkdtempSync(join(tmpdir(), "office-")), "office.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const m = await import(file);

async function parts(path, pick) {
  const zip = await JSZip.loadAsync(readFileSync(new URL(path, import.meta.url)));
  const out = {};
  for (const name of pick(Object.keys(zip.files))) out[name] = await zip.file(name).async("string");
  return out;
}

test("Excel: alle Tabellenblätter als Markdown-Tabellen, Lücken und Sonderzeichen erhalten", async () => {
  const md = m.xlsxToMarkdown("Plan", await parts("./fixtures/beispiel.xlsx", m.xlsxNeededParts));
  assert.match(md, /^# Plan\n\n## Tabelle: Dienstplan\n\n\| Name \| Schicht \| Stunden \|/);
  assert.match(md, /\| Erika Muster \| Früh \\\| A \| 7\.5 \|/);
  assert.ok(md.includes("|  |  |  |  | Lücke |"));
  assert.match(md, /## Tabelle: Vorgaben\n\n\| Ruhezeit 11 Stunden & mehr \|/);
});

test("PowerPoint: Folien als Abschnitte", async () => {
  const md = m.pptxToMarkdown("Vortrag", await parts("./fixtures/beispiel.pptx", m.pptxNeededParts));
  assert.match(md, /## Folie 1\n\nFolientitel\n\nPunkt eins/);
});

test("Quelltext wird als Codeblock übernommen", () => {
  assert.equal(m.codeToMarkdown("index", "index.ts", "const a = 1;\r\n"), "# index\n\nDatei: index.ts\n\n```ts\nconst a = 1;\n```\n");
  assert.match(m.codeToMarkdown("x", "x.md.txt", "```\ninnen\n```"), /^# x\n\nDatei: x\.md\.txt\n\n~~~~\n/);
});

test("Text und Binärdateien werden unterschieden", () => {
  const enc = new TextEncoder();
  assert.equal(m.textEncoding(enc.encode("Grüße")), "utf-8");
  assert.equal(m.textEncoding(new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65, 0x20, 0x61, 0x75, 0x73, 0x20, 0x57, 0x69, 0x6e])), "windows-1252");
  assert.equal(m.textEncoding(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03])), null);
  assert.equal(m.textEncoding(new Uint8Array([0x1f, 0x8b, 0x08, 0x08, 0x01, 0x02])), null);
});

test("Word-Ersatzweg liest Absätze und Überschriften", async () => {
  const md = m.docxToMarkdown("BV", await parts("./fixtures/beispiel.docx", m.docxNeededParts));
  assert.match(md, /^# BV\n\n## Betriebsvereinbarung\n\nParagraf 1 Geltungsbereich\n$/);
});

test("Geschützte bzw. alte Office-Dateien werden erkannt", () => {
  assert.equal(m.isOleContainer(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0])), true);
  assert.equal(m.isOleContainer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0])), false);
});
