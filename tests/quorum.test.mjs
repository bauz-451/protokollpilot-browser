import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/quorum.ts", import.meta.url), "utf8");
const file = join(mkdtempSync(join(tmpdir(), "qu-")), "m.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const { quorumNeeded, sessionQuorum, voteQuorum } = await import(file);

test("§ 33 Abs. 2: mindestens die Hälfte genügt", () => {
  assert.equal(quorumNeeded(10), 5);
  assert.equal(quorumNeeded(9), 5);
  assert.equal(quorumNeeded(1), 1);
  assert.equal(sessionQuorum(10, 5, 0).state, "gegeben");
  assert.equal(sessionQuorum(10, 6, 0).state, "fehlt");
  assert.equal(sessionQuorum(9, 5, 0).state, "fehlt");
  assert.equal(sessionQuorum(0, 0, 0).state, "offen");
  assert.equal(sessionQuorum(10, 5, 0).text, "Beschlussfähig: 5 anwesend, mindestens 5 nötig");
});

test("§ 33 Abs. 2: Ersatzmitglieder vertreten nur fehlende Mitglieder", () => {
  const q = sessionQuorum(10, 6, 2);
  assert.equal(q.counted, 6);
  assert.equal(q.state, "gegeben");
  const extra = sessionQuorum(10, 1, 3);
  assert.equal(extra.counted, 10);
  assert.equal(extra.tooManySubstitutes, true);
});

test("§ 33 Abs. 2: je Abstimmung zählen Ja, Nein und Enthaltung", () => {
  assert.equal(voteQuorum(10, { yes: 3, no: 1, abstain: 1 }).state, "gegeben");
  assert.equal(voteQuorum(10, { yes: 3, no: 1, abstain: 0 }).state, "fehlt");
  assert.equal(voteQuorum(0, { yes: 3, no: 0, abstain: 0 }).state, "offen");
});
