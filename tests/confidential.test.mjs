import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/confidential.ts", import.meta.url), "utf8");
const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const file = join(mkdtempSync(join(tmpdir(), "conf-")), "confidential.mjs");
writeFileSync(file, out);
const { confidentialItems, confidentialWarning } = await import(file);

const items = [
  { number: "1", title: "Eröffnung" },
  { number: "2", title: "Umstrukturierung", confidential: true },
  { number: "3", title: "", confidential: true },
  { number: "4", title: "Verschiedenes", confidential: false },
];

test("nur ausdrücklich markierte TOPs gelten als vertraulich", () => {
  assert.deepEqual(confidentialItems(items).map((i) => i.number), ["2", "3"]);
});

test("keine Warnung ohne vertrauliche TOPs", () => {
  assert.equal(confidentialWarning([items[0], items[3]], "Der Ausdruck"), "");
});

test("Warnung nennt alle vertraulichen TOPs und § 79", () => {
  const text = confidentialWarning(items, "Der Ausdruck");
  assert.match(text, /^Der Ausdruck enthält 2 TOPs, die/);
  assert.match(text, /TOP 2 – Umstrukturierung/);
  assert.match(text, /TOP 3 – ohne Titel/);
  assert.match(text, /§ 79 BetrVG/);
  assert.ok(!text.includes("Verschiedenes"));
});

test("Einzahl bei einem TOP", () => {
  assert.match(confidentialWarning([items[1]], "Der Auszug"), /einen TOP, der als vertraulich nach § 79 BetrVG markiert ist/);
});
