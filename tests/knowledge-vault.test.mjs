import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import ts from "typescript";

const src = readFileSync(new URL("../src/knowledge/vault-files.ts", import.meta.url), "utf8");
const dir = mkdtempSync(join(tmpdir(), "wissen-"));
const file = join(dir, "vault-files.mjs");
writeFileSync(file, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText);
const m = await import(file);

const doc = (over) => ({ id: "1", title: "BetrVG Auszug", fileName: "BetrVG.pdf", importedAt: "2026-12-04T09:00:00Z", markdown: "# BetrVG Auszug\n\n## Seite 1\n\nText\n", agentRelease: true, personal: false, ...over });

test("Dateinamen sind unter Windows und in Obsidian gültig", () => {
  assert.equal(m.safeFileName('a/b:c*?"<>|#^[x]. '), "a b c x");
  assert.equal(m.safeFileName("   "), "Dokument");
  assert.equal(m.titleFromFileName("Gesetz § 87.docx"), "Gesetz § 87");
});

test("PDF-Seiten werden als Abschnitte übernommen", () => {
  const md = m.pdfPagesToMarkdown("Titel", ["Erste Seite", "  "]);
  assert.match(md, /^# Titel\n\n## Seite 1\n\nErste Seite\n\n## Seite 2\n\n_\(kein Text erkannt\)_/);
  assert.deepEqual(m.headings(md), ["Titel", "Seite 1", "Seite 2"]);
});

test("Vault enthält Regeln, Index und Unterlagen; personenbezogene nur auf Wunsch", () => {
  const docs = [doc(), doc({ id: "2", title: "Wochenraster", personal: true, agentRelease: false }), doc({ id: "3" })];
  const files = m.buildObsidianVault(docs, "# Regeln", { includePersonal: false });
  const paths = files.map((f) => f.path);
  assert.ok(paths.includes("ProtokollPilot-Wissen/" + m.RULES_FILE_NAME));
  assert.ok(paths.includes("ProtokollPilot-Wissen/Unterlagen/BetrVG Auszug.md"));
  assert.ok(paths.includes("ProtokollPilot-Wissen/Unterlagen/BetrVG Auszug (2).md"));
  assert.ok(!paths.some((p) => p.includes("Wochenraster")));
  const withPersonal = m.buildObsidianVault(docs, "# Regeln", { includePersonal: true });
  const raster = withPersonal.find((f) => f.path.includes("Wochenraster"));
  assert.match(raster.content, /personenbezogen: true\nagent_freigabe: false/);
  assert.match(withPersonal.find((f) => f.path.endsWith("Index.md")).content, /Wochenraster\]\] \(nicht für den Agenten freigegeben\)/);
});

test("Regeldatei enthält die verbindlichen Vorgaben", () => {
  for (const s of ["ausschließlich aus den Unterlagen", "[Quelle: Dokument, Abschnitt]", "ausdrücklicher Freigabe", "fragt, ob dazu recherchiert werden darf"]) assert.ok(m.DEFAULT_RULES.includes(s), s);
});

test("Zip lässt sich mit unzip prüfen und lesen", () => {
  assert.equal(m.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const zip = m.buildZip([{ path: "Ordner/Übersicht.md", content: "# Hallo Ä\n" }, { path: "b.md", content: "x" }]);
  const z = join(dir, "t.zip");
  writeFileSync(z, zip);
  execFileSync("unzip", ["-tq", z]);
  assert.equal(execFileSync("unzip", ["-p", z, "Ordner/Übersicht.md"]).toString(), "# Hallo Ä\n");
});

test("Doppelte: gleicher Text oder gleicher Name und Größe; nur nicht freigegebene Kopien werden gelöscht", () => {
  const d = (id, over) => doc({ id, importedAt: `2026-12-04T09:0${id}:00Z`, ...over });
  const docs = [
    d("1", { markdown: "A", agentRelease: true }),
    d("2", { markdown: "A", agentRelease: false, fileName: "Kopie.pdf" }),
    d("3", { markdown: "B", fileName: "x.pdf", size: 10, agentRelease: false }),
    d("4", { markdown: "B2", fileName: "X.pdf", size: 10, agentRelease: false }),
    d("5", { markdown: "C", fileName: "index.ts", size: 1 }),
    d("6", { markdown: "D", fileName: "index.ts", size: 2 }),
  ];
  const groups = m.duplicateGroups(docs, (x) => x.markdown);
  assert.deepEqual(groups.map((g) => g.map((x) => x.id).sort()), [["1", "2"], ["3", "4"]]);
  assert.deepEqual(m.duplicatesToDelete(groups[0]).map((x) => x.id), ["2"]);
  // keine Kopie freigegeben: die zuletzt eingelesene bleibt
  assert.deepEqual(m.duplicatesToDelete(groups[1]).map((x) => x.id), ["3"]);
  // alle freigegeben: nichts löschen
  assert.deepEqual(m.duplicatesToDelete([d("7", { agentRelease: true }), d("8", { agentRelease: true })]), []);
});

test("Doppelte: Kopie-Zusätze, frühe Importe ohne Größe, abweichende Titelzeile", () => {
  assert.equal(m.baseFileName("2. PKHB_2019(1).pdf"), "2. pkhb_2019.pdf");
  assert.equal(m.baseFileName("Plan - Kopie (2).docx"), "plan.docx");
  assert.equal(m.comparableText("# Titel A\n\nText  eins\r\nzwei"), m.comparableText("# Titel B\n\nText eins zwei\n"));
  const d = (id, over) => doc({ id, importedAt: `2026-12-04T09:0${id}:00Z`, ...over });
  const docs = [
    d("1", { fileName: "2. PKHB_2019.pdf", size: 5, markdown: "x" }),
    d("2", { fileName: "2. PKHB_2019(1).pdf", size: 5, markdown: "y" }),
    d("3", { fileName: "04-Codeanhang.docx", markdown: "alt", agentRelease: true }),
    d("4", { fileName: "04-Codeanhang.docx", size: 9, markdown: "neu", agentRelease: true }),
    d("5", { fileName: "04-Codeanhang.docx", size: 9, markdown: "neu", agentRelease: false, personal: true }),
    d("6", { fileName: "a.md", size: 1, path: "K/a.md", markdown: "v1" }),
    d("7", { fileName: "a.md", size: 2, path: "K/a.md", markdown: "v2" }),
    d("8", { fileName: "a.md", size: 3, path: "Z/a.md", markdown: "v3" }),
  ];
  const groups = m.duplicateGroups(docs, (x) => x.markdown);
  assert.deepEqual(groups.map((g) => g.map((x) => x.id).sort()), [["1", "2"], ["3", "4", "5"], ["6", "7"]]);
  assert.deepEqual(m.duplicatesToDelete(groups[1]).map((x) => x.id), ["5"]);
  assert.deepEqual(m.duplicatesToDelete(groups[1], { includeReleased: true }).map((x) => x.id), ["3", "5"]);
});
