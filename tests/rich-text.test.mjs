import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/rich-text-blocks.ts", import.meta.url), "utf8");
const file = join(mkdtempSync(join(tmpdir(), "rt-")), "m.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const { richTextBlocks } = await import(file);

test("Word-Export behält Fett, Kursiv, Listen und Überschriften", () => {
  const blocks = richTextBlocks("<h4>Ergebnis</h4><p>Der <strong>Betriebsrat</strong> stimmt <em>einstimmig</em> zu &amp; fertig.</p><ul><li>Erstens</li><li><u>Zweitens</u></li></ul><ol><li>A</li><li>B</li></ol>Zeile 1<br>Zeile 2<blockquote>Zitat</blockquote>");
  assert.deepEqual(blocks.map((b) => [b.kind, b.number, b.runs.map((r) => r.text).join("")]), [
    ["ueberschrift", undefined, "Ergebnis"],
    ["absatz", undefined, "Der Betriebsrat stimmt einstimmig zu & fertig."],
    ["punkt", undefined, "Erstens"],
    ["punkt", undefined, "Zweitens"],
    ["nummer", 1, "A"],
    ["nummer", 2, "B"],
    ["absatz", undefined, "Zeile 1"],
    ["absatz", undefined, "Zeile 2"],
    ["zitat", undefined, "Zitat"],
  ]);
  const runs = blocks[1].runs;
  assert.deepEqual(runs.map((r) => [r.text, r.bold, r.italic]), [["Der ", false, false], ["Betriebsrat", true, false], [" stimmt ", false, false], ["einstimmig", false, true], [" zu & fertig.", false, false]]);
  assert.equal(blocks[3].runs[0].underline, true);
});

test("Leere Absätze und reiner Leerraum fallen weg", () => {
  assert.deepEqual(richTextBlocks("<p> </p><div></div><br>"), []);
});
