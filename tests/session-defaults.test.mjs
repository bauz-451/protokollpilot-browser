import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/protocol-writer.ts", import.meta.url), "utf8");
const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const file = join(mkdtempSync(join(tmpdir(), "pw-")), "protocol-writer.mjs");
writeFileSync(file, out);
const { berlinTime, substituteStatement } = await import(file);

test("Beginn wird als Berliner Uhrzeit HH:MM gesetzt", () => {
  assert.equal(berlinTime(new Date("2026-12-10T08:05:00Z")), "09:05");
  assert.equal(berlinTime(new Date("2026-07-10T08:05:00Z")), "10:05");
  assert.match(berlinTime(), /^\d{2}:\d{2}$/);
});

test("§-79-Belehrung nur bei Ersatzmitgliedern", () => {
  assert.match(substituteStatement(2), /§ 79 BetrVG/);
  assert.doesNotMatch(substituteStatement(0), /§ 79/);
  assert.match(substituteStatement(0), /keine Ersatzmitglieder/);
});
