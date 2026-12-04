import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/pseudonymize.ts", import.meta.url), "utf8");
const file = join(mkdtempSync(join(tmpdir(), "ps-")), "m.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const { findNameCandidates, alias, replaceNames } = await import(file);

test("V7: Namen nach Anrede und bekannte Sprecher werden vorgeschlagen", () => {
  const found = findNameCandidates(["<p>Frau Erika Musterfrau berichtet, Herr Meier widerspricht. Der Betriebsrat stimmt zu.</p>"], ["Max Mustermann", "Ein Mitglied"]);
  assert.deepEqual(found, ["Erika Musterfrau", "Max Mustermann", "Meier"]);
  assert.deepEqual(findNameCandidates(["Frau Erika Beispiel und Herr Beispiel"], []), ["Erika Beispiel"]);
});

test("V7: Platzhalter A, B … Z, AA", () => {
  assert.equal(alias(0), "Person A");
  assert.equal(alias(25), "Person Z");
  assert.equal(alias(26), "Person AA");
});

test("V7: Ersetzen nur ganzer Namen, Nachname allein, HTML-Tags bleiben", () => {
  const map = [{ name: "Erika Musterfrau", alias: "Person A" }, { name: "Meier", alias: "Person B" }];
  assert.equal(replaceNames("Erika Musterfrau und Frau Musterfrau; Meierhof bleibt, Meier nicht.", map), "Person A und Frau Person A; Meierhof bleibt, Person B nicht.");
  assert.equal(replaceNames('<p class="Meier"><strong>Meier</strong> sagt</p>', map, true), '<p class="Meier"><strong>Person B</strong> sagt</p>');
  assert.equal(replaceNames("unverändert", [], false), "unverändert");
});
