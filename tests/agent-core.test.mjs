import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../src/agent/core.ts", import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "agent-"));
const file = join(dir, "core.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const m = await import(file);

const docs = [
  { id: "a", title: "BetrVG Auszug", agentRelease: true, markdown: "# BetrVG Auszug\n\n## Seite 1\n\n§ 87 Mitbestimmungsrechte: Der Betriebsrat hat bei Beginn und Ende der täglichen Arbeitszeit mitzubestimmen.\n\n## Seite 2\n\n§ 99 Mitbestimmung bei personellen Einzelmaßnahmen wie Einstellung und Eingruppierung." },
  { id: "b", title: "Urlaubsregelung", agentRelease: true, markdown: "# Urlaubsregelung\n\nVorwort ohne Überschrift.\n\n## Urlaubsantrag\n\nUrlaub wird schriftlich beantragt." },
  { id: "c", title: "Gesperrt", agentRelease: false, markdown: "# Gesperrt\n\n## Arbeitszeit\n\nGeheime Arbeitszeit-Regelung." },
];

test("Abschnitte: Titel wird übersprungen, Text vor der ersten Überschrift heißt „Anfang“", () => {
  const p = m.passages(docs[1]);
  assert.deepEqual(p.map((x) => x.section), ["Anfang", "Urlaubsantrag"]);
  const long = m.passages({ id: "x", title: "L", agentRelease: true, markdown: "# L\n\n## Teil\n\n" + Array.from({ length: 30 }, (_, i) => `Absatz ${i} ` + "wort ".repeat(30)).join("\n\n") });
  assert.ok(long.length > 1 && long.every((x) => x.text.length <= 1400 && /^Teil \(Teil \d+\)$/.test(x.section)));
});

test("Suche: nur freigegebene Unterlagen, passender Abschnitt zuerst, nichts bei fremden Begriffen", () => {
  const index = m.buildIndex(docs);
  const hits = m.search(index, "Wann bestimmt der Betriebsrat bei der Arbeitszeit mit?");
  assert.equal(hits[0].docTitle, "BetrVG Auszug");
  assert.equal(hits[0].section, "Seite 1");
  assert.ok(hits.every((h) => h.docId !== "c"));
  assert.deepEqual(m.search(index, "Wie hoch ist die Pendlerpauschale?"), []);
  assert.equal(m.search(index, "Eingruppierung")[0].section, "Seite 2");
});

test("Antwort: [n] wird zu [Quelle: Dokument, Abschnitt], unbekannte Nummern fallen weg", () => {
  const hits = m.search(m.buildIndex(docs), "Arbeitszeit Eingruppierung");
  const r = m.checkAnswer("<think>überlegen</think>Der Betriebsrat bestimmt bei der Arbeitszeit mit [1]. Unbekannt [9].\n\nBei Eingruppierungen gilt § 99 [2].", hits);
  assert.equal(r.kind, "antwort");
  assert.ok(r.text.includes(`[Quelle: ${hits[0].docTitle}, ${hits[0].section}]`));
  assert.ok(!r.text.includes("[9]") && !r.text.includes("think"));
  assert.equal(r.cited.length, 2);
  assert.equal(r.unbelegt, 0);
});

test("Antwort ohne Beleg oder mit KEINE_ANTWORT gilt als Wissenslücke", () => {
  const hits = m.search(m.buildIndex(docs), "Arbeitszeit");
  assert.deepEqual(m.checkAnswer("KEINE_ANTWORT: Es fehlen Angaben zur Pendlerpauschale.", hits), { kind: "luecke", missing: "Es fehlen Angaben zur Pendlerpauschale." });
  assert.equal(m.checkAnswer("Das weiß ich aus allgemeinem Wissen.", hits).kind, "luecke");
  assert.match(m.gapMessage("Pendlerpauschale?", ""), /keine Antwort.*Es fehlt: Angaben zu „Pendlerpauschale\?“.*Darf ich dazu im Internet recherchieren\?/);
});

test("Anweisung enthält Regeln, nummerierte Quellen und bleibt im Zeichenbudget", () => {
  const hits = [{ docId: "a", docTitle: "D", section: "S", text: "x".repeat(5000), score: 1 }, { docId: "b", docTitle: "E", section: "T", text: "y".repeat(5000), score: 1 }];
  const [sys, user] = m.buildMessages("## 1. Wissensquelle\nNur Unterlagen.", "Frage?", hits);
  assert.match(sys.content, /Wissensquelle/);
  assert.match(sys.content, /KEINE_ANTWORT/);
  assert.match(user.content, /\[1\] Dokument: D \| Abschnitt: S/);
  assert.ok(user.content.length < m.SOURCE_BUDGET + 400);
});

test("Modellvorschlag nach Hardware", () => {
  const hw = (o) => ({ webgpu: true, vendor: "", architecture: "", description: "", f16: true, memoryGB: 8, maxBufferMB: 4096, ...o });
  assert.equal(m.recommend(hw({ webgpu: false })).base, null);
  assert.equal(m.recommend(hw({ vendor: "nvidia" })).base, "Qwen3.5-4B");
  assert.equal(m.recommend(hw({ vendor: "intel" })).base, "Qwen3.5-2B");
  assert.equal(m.recommend(hw({ vendor: "intel", memoryGB: 2 })).base, "Qwen3.5-0.8B");
  assert.equal(m.modelId("Qwen3.5-4B", true), "Qwen3.5-4B-q4f16_1-MLC");
  assert.equal(m.modelId("Qwen3.5-4B", false), "Qwen3.5-4B-q4f32_1-MLC");
});

test("Abbruch der Grafikkarte wird erkannt", () => {
  assert.equal(m.isGpuLost(new Error("A valid external Instance reference no longer exists.")), true);
  assert.equal(m.isGpuLost(new Error("Device was lost. This can happen due to insufficient memory")), true);
  assert.equal(m.isGpuLost(new Error("Kein Modell geladen.")), false);
});

test("V11: Fristfragen erkennen, Fristen nicht berechnen", async () => {
  const { isDeadlineQuestion, buildMessages, unsourcedDates, checkAnswer } = m;
  assert.equal(isDeadlineQuestion("Bis wann muss der Betriebsrat widersprechen?"), true);
  assert.equal(isDeadlineQuestion("Welche Frist gilt bei der Anhörung?"), true);
  assert.equal(isDeadlineQuestion("Wer leitet die Sitzung?"), false);
  const [system] = buildMessages("Regeln", "Frage", []);
  assert.match(system.content, /Berechne niemals Fristen/);
  assert.deepEqual(unsourcedDates("Die Frist endet am 12.03.2027.", ["Die Frist beträgt eine Woche."]), ["12.03.2027"]);
  assert.deepEqual(unsourcedDates("Gültig ab 1. Januar 2026 [1]", ["Inkrafttreten: 1. Januar 2026"]), []);
  const hits = [{ docTitle: "BV", section: "§ 2", text: "Der Widerspruch ist binnen einer Woche einzulegen." }];
  const answer = checkAnswer("Der Widerspruch ist binnen einer Woche einzulegen [1], also bis 10.12.2026.", hits);
  assert.equal(answer.kind, "antwort");
  assert.deepEqual(answer.datumUnbelegt, ["10.12.2026"]);
});
