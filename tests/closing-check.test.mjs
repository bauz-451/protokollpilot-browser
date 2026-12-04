import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/closing-check.ts", import.meta.url), "utf8");
const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const file = join(mkdtempSync(join(tmpdir(), "close-")), "closing-check.mjs");
writeFileSync(file, out);
const { closingIssues, isValidTime } = await import(file);

const complete = {
  quorumState: "gegeben", invitationSentOnTime: true, chair: "A", recorder: "B",
  tops: [{ number: "1", title: "Eröffnung", hasNotes: true, decision: "", hasVote: false }],
};

test("vollständige Sitzung hat keine offenen Punkte", () => {
  assert.deepEqual(closingIssues(complete), []);
});

test("fehlende Angaben werden gemeldet", () => {
  const issues = closingIssues({
    quorumState: "offen", invitationSentOnTime: false, chair: " ", recorder: "",
    tops: [
      { number: "2", title: "Mehrarbeit", hasNotes: false, decision: "", hasVote: false },
      { number: "3", title: "", hasNotes: true, decision: "Zustimmung", hasVote: false },
      { number: "4", title: "Urlaub", hasNotes: true, decision: "", hasVote: true },
    ],
  });
  assert.equal(issues.length, 7);
  assert.ok(issues.some((i) => i.includes("nicht geprüft")));
  assert.ok(issues.includes("TOP 2 – Mehrarbeit: noch keine Notizen."));
  assert.ok(issues.includes("TOP 3: Beschlusswortlaut ohne Abstimmung."));
  assert.ok(issues.includes("TOP 4 – Urlaub: Abstimmung ohne Beschlusswortlaut."));
});

test("fehlende Beschlussfähigkeit wird benannt", () => {
  assert.match(closingIssues({ ...complete, quorumState: "fehlt" })[0], /nicht gegeben/);
});

test("Endzeit muss HH:MM sein", () => {
  assert.ok(isValidTime("18:45"));
  assert.ok(!isValidTime(""));
  assert.ok(!isValidTime("24:00"));
});
