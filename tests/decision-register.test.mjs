import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const src = readFileSync(new URL("../app/decision-register.ts", import.meta.url), "utf8");
const file = join(mkdtempSync(join(tmpdir(), "dr-")), "m.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const { extractDecisions, validTracking, isOverdue, filterDecisions } = await import(file);

const rows = [
  { id: "p1", sessionDate: "2026-11-01", committee: "Betriebsrat", payload: JSON.stringify({ agenda: [
    { id: "a", number: "1", title: "Eröffnung", decision: "" },
    { id: "b", number: "2", title: "Überstunden", decision: "Der Betriebsrat stimmt zu.", vote: { yes: 5, no: 1, abstain: 0 } },
  ] }) },
  { id: "p2", sessionDate: "2026-12-01", committee: "Betriebsrat", payload: JSON.stringify({ agenda: [
    { id: "c", number: "3", title: "Dienstplan", decision: "", vote: { yes: 2, no: 3, abstain: 1, wording: "Antrag abgelehnt" } },
  ] }) },
  { id: "kaputt", sessionDate: "2026-12-02", committee: "Betriebsrat", payload: "{" },
];

test("Register: nur TOPs mit Beschluss oder Abstimmung, neueste zuerst", () => {
  const list = extractDecisions(rows, new Map([["p1/b", { status: "erledigt", dueDate: "2026-11-30", note: "umgesetzt" }]]));
  assert.deepEqual(list.map((e) => [e.protocolId, e.itemId, e.status]), [["p2", "c", "offen"], ["p1", "b", "erledigt"]]);
  assert.equal(list[0].decision, "Antrag abgelehnt");
  assert.equal(list[1].note, "umgesetzt");
});

test("Register: Eingaben prüfen, Überfälligkeit und Filter", () => {
  assert.equal(validTracking({ status: "in Arbeit", dueDate: "2026-12-31", note: "" }), true);
  assert.equal(validTracking({ status: "fertig", dueDate: "", note: "" }), false);
  assert.equal(validTracking({ status: "offen", dueDate: "31.12.2026", note: "" }), false);
  assert.equal(isOverdue({ status: "offen", dueDate: "2026-12-01", note: "" }, "2026-12-04"), true);
  assert.equal(isOverdue({ status: "erledigt", dueDate: "2026-12-01", note: "" }, "2026-12-04"), false);
  assert.equal(isOverdue({ status: "offen", dueDate: "", note: "" }, "2026-12-04"), false);
  const list = extractDecisions(rows, new Map([["p2/c", { status: "offen", dueDate: "2026-12-02", note: "" }]]));
  assert.equal(filterDecisions(list, "ueberfaellig", "", "2026-12-04").length, 1);
  assert.equal(filterDecisions(list, "alle", "überstunden", "2026-12-04")[0].itemId, "b");
});
