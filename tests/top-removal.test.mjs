import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/top-removal.ts", import.meta.url), "utf8");
const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const file = join(mkdtempSync(join(tmpdir(), "rm-")), "top-removal.mjs");
writeFileSync(file, out);
const { removeTopQuestion, UNDO_SECONDS } = await import(file);

test("leerer TOP: kurze Rückfrage mit Rückgängig-Hinweis", () => {
  const q = removeTopQuestion({ number: "3", title: "", hasNotes: false, hasDecision: false, hasVote: false, attachments: 0 });
  assert.match(q, /^TOP 3 entfernen\?/);
  assert.doesNotMatch(q, /Dabei/);
  assert.match(q, new RegExp(`${UNDO_SECONDS} Sekunden`));
});

test("TOP mit Inhalt nennt alles, was mit entfernt wird", () => {
  const q = removeTopQuestion({ number: "2", title: "Mehrarbeit", hasNotes: true, hasDecision: true, hasVote: true, attachments: 2 });
  assert.match(q, /^TOP 2 – Mehrarbeit entfernen\?/);
  assert.match(q, /Notizen und Wortbeiträge, der Beschlusswortlaut, die Abstimmung und 2 Anlagen entfernt/);
});

test("eine Anlage im Singular", () => {
  const q = removeTopQuestion({ number: "1", title: "X", hasNotes: false, hasDecision: false, hasVote: false, attachments: 1 });
  assert.match(q, /Dabei werden auch 1 Anlage entfernt/);
});
