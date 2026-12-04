import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/formalities.ts", import.meta.url), "utf8");
const file = join(mkdtempSync(join(tmpdir(), "fm-")), "m.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const { emptyFormalities, normalizeFormalities, validFormalities, formalityChecks } = await import(file);

test("§ 34: Grundpunkte offen, nicht zutreffende Punkte entfallen", () => {
  const checks = formalityChecks(emptyFormalities());
  assert.deepEqual(checks.map((c) => c.key), ["signedChair", "signedMember", "attendanceList", "objections"]);
  assert.ok(checks.every((c) => !c.done));
});

test("§ 34: Video/Telefon und Arbeitgeber/Gewerkschaft erzeugen eigene Punkte", () => {
  const f = { ...emptyFormalities(), signedChair: true, remoteParticipants: true, externalParticipants: true, extractHandedOver: true, objections: "beigefuegt" };
  const checks = formalityChecks(f);
  assert.deepEqual(checks.map((c) => [c.key, c.done]), [
    ["signedChair", true], ["signedMember", false], ["attendanceList", false],
    ["remoteConfirmations", false], ["extractHandedOver", true], ["objections", true],
  ]);
});

test("§ 34: alte Protokolle ohne Angaben und ungültige Werte werden bereinigt", () => {
  assert.deepEqual(normalizeFormalities(undefined), emptyFormalities());
  assert.deepEqual(normalizeFormalities({ signedChair: "ja", objections: "vielleicht", name: "X" }), emptyFormalities());
  assert.equal(validFormalities(undefined), true);
  assert.equal(validFormalities(emptyFormalities()), true);
  assert.equal(validFormalities({ ...emptyFormalities(), objections: "x" }), false);
  assert.equal(validFormalities({ signedChair: true }), false);
});
