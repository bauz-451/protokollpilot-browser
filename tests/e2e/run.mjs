/**
 * Ende-zu-Ende-Test mit erfundenen Daten. Startet einen Browser gegen
 * `vite preview` (BASE_URL, Standard http://127.0.0.1:4173/) und prüft:
 * Tresor, Speichern, Anlagen, Verschlüsselung im Speicher, keine
 * Netzwerkzugriffe nach außen, Sperre, Einzeltab, Word-Export, OCR,
 * Sicherung und Wiederherstellung.
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.env.BASE_URL || "http://127.0.0.1:4173/";
const PASS = "Erfundene-Testpassphrase-2026";
const MARKER = "GEHEIM-TESTINHALT-4711";
const origin = new URL(BASE).origin;
const results = [];
const step = async (name, fn) => {
  const t = Date.now();
  try { await fn(); results.push(`✓ ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push(`✗ ${name}: ${e.message}`); if (process.env.DEBUG) await page.screenshot({ path: "/tmp/e2e-fail.png" }).catch(() => {}); throw e; }
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const external = [];
const apiToServer = [];
const errors = [];
function watch(page) {
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["data:", "blob:"].includes(u.protocol) && u.origin !== origin) external.push(r.url());
  });
  page.on("response", (r) => { if (/\/api\//.test(r.url()) && !r.fromServiceWorker()) apiToServer.push(r.url()); });
  page.on("pageerror", (e) => errors.push(e.message));
}
const page = await ctx.newPage();
watch(page);

async function pngWithText(text) {
  const p = await ctx.newPage();
  const data = await p.evaluate((t) => {
    const c = document.createElement("canvas"); c.width = 900; c.height = 200;
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 900, 200);
    g.fillStyle = "#000"; g.font = "48px sans-serif"; g.fillText(t, 30, 110);
    return c.toDataURL("image/png").split(",")[1];
  }, text);
  await p.close();
  return Buffer.from(data, "base64");
}

await step("Tresor einrichten und Profil anlegen", async () => {
  await page.goto(BASE);
  await page.getByLabel("Passphrase", { exact: true }).fill(PASS);
  await page.getByLabel("Passphrase wiederholen").fill(PASS);
  await page.getByRole("button", { name: "Tresor anlegen" }).click();
  await page.getByLabel("Vorname").fill("Erika");
  await page.getByLabel("Nachname").fill("Musterfrau");
  await page.getByLabel("Arbeitgeber").fill("Beispiel GmbH");
  await page.getByRole("button", { name: /Profil speichern/ }).click();
  await page.getByRole("button", { name: /Neue Sitzung starten/ }).waitFor();
  assert.equal(await page.getByLabel("Geburtsdatum").count(), 0);
  const profile = await page.evaluate(async () => (await (await fetch("/api/profile")).json()).profile);
  assert.equal(profile.firstName, "Erika");
  assert.ok(!("birthDate" in profile), "Geburtsdatum wird noch ausgegeben");
});

await step("Neue Sitzung, Dialogbeitrag und Zwischenspeichern", async () => {
  await page.getByRole("button", { name: /Neue Sitzung starten/ }).click();
  await page.getByText(/Automatisch gespeichert/).waitFor({ timeout: 10000 });
  const box = page.getByPlaceholder("Kernaussage sachlich und möglichst kurz festhalten …");
  await box.fill(`Beitrag mit ${MARKER}`);
  await page.getByRole("button", { name: "Beitrag übernehmen" }).click();
  await page.getByText(MARKER).first().waitFor();
  await page.locator(".moreMenu > summary").click();
  await page.getByRole("button", { name: "Zwischenspeichern" }).click();
  await page.waitForTimeout(1500);
  // „Neues Thema“ darf einen noch nicht übernommenen Beitrag nicht löschen (bekannter Fehler aus dem Übergabeprotokoll).
  await box.fill("Entwurf, noch nicht übernommen");
  await page.getByRole("button", { name: /Neues Thema/ }).click();
  assert.equal(await box.inputValue(), "Entwurf, noch nicht übernommen");
  await box.fill("");
});

await step("Prüfliste nach § 34 BetrVG im Sitzungsassistenten", async () => {
  const open = page.getByRole("button", { name: "‹ Assistent öffnen" });
  if (await open.count()) await open.click();
  await page.getByText("0 von 4 Punkten erledigt").waitFor();
  await page.getByRole("button", { name: /Unterschrift Vorsitz/ }).click();
  await page.locator("#formalities-data").waitFor();
  await page.getByLabel("Niederschrift vom Vorsitz unterschrieben").check();
  await page.getByLabel("Arbeitgeber oder Gewerkschaftsbeauftragte haben teilgenommen").check();
  await page.getByLabel("Einwendungen gegen die Niederschrift").selectOption("keine");
  await page.getByRole("button", { name: /Schließen und zu den Notizen/ }).click();
  await page.getByText("2 von 5 Punkten erledigt").waitFor();
  await page.getByRole("button", { name: /Abschrift Arbeitgeber\/Gewerkschaft/ }).waitFor();
});

await step("Keine vorbelegten Rechtsfakten in einer neuen Sitzung", async () => {
  await page.getByRole("button", { name: /Einladung rechtzeitig/ }).click();
  const invitation = page.getByLabel(/Einladung rechtzeitig zugesandt/);
  await invitation.waitFor();
  if (await invitation.isChecked()) throw new Error("Einladung ist vorab angehakt");
  const start = await page.getByLabel("Beginn").inputValue();
  if (start === "06:00" || !/^\d{2}:\d{2}$/.test(start)) throw new Error(`Beginn unerwartet: ${start}`);
  await page.getByRole("button", { name: /Schließen und zu den Notizen/ }).click();
});

await step("Beschlussfähigkeit nach § 33 Abs. 2 BetrVG wird angezeigt", async () => {
  await page.getByRole("button", { name: /Beschlussfähigkeit bestätigt/ }).click();
  await page.getByLabel("Feste Gremiummitglieder").fill("10");
  await page.getByLabel("Davon nicht anwesend").fill("5");
  await page.getByLabel("Ersatzmitglieder").fill("0");
  await page.getByText("Beschlussfähig: 5 anwesend, mindestens 5 nötig").waitFor();
  await page.getByLabel("Davon nicht anwesend").fill("6");
  await page.getByText("Nicht beschlussfähig: 4 anwesend, mindestens 5 nötig").first().waitFor();
  await page.getByLabel("Ersatzmitglieder").fill("1");
  await page.getByText("Beschlussfähig: 5 anwesend, mindestens 5 nötig").first().waitFor();
  await page.getByRole("button", { name: /Schließen und zu den Notizen/ }).click();
  await page.getByRole("button", { name: /Abstimmung erfassen/ }).first().click();
  await page.getByLabel("Ja-Stimmen").fill("3");
  await page.getByText("Nicht beschlussfähig: 3 stimmen ab, mindestens 5 nötig").waitFor();
  await page.getByLabel("Enthaltungen").fill("2");
  await page.getByText("Beschlussfähig: 5 stimmen ab, mindestens 5 nötig").waitFor();
  await page.getByRole("button", { name: "Abbrechen" }).click();
});

await step("Dialogfenster: Fokus im Fenster, Tab bleibt drin, Esc schließt", async () => {
  const opener = page.getByRole("button", { name: /Abstimmung erfassen/ }).first();
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Abstimmung erfassen" });
  await dialog.waitFor();
  const inside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  if (!(await inside())) throw new Error("Fokus nicht im Fenster");
  for (let i = 0; i < 25; i++) await page.keyboard.press("Tab");
  if (!(await inside())) throw new Error("Tab verlässt das Fenster");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  const back = await page.evaluate(() => document.activeElement?.textContent || "");
  if (!/Abstimmung erfassen/.test(back)) throw new Error(`Fokus nicht zurück: ${back}`);
});

await step("Anlage hochladen und über den Service Worker anzeigen", async () => {
  const png = await pngWithText("Anlage");
  const inputs = await page.locator('input[type="file"]').all();
  let done = false;
  for (const candidate of inputs) {
    const accept = (await candidate.getAttribute("accept")) || "";
    const multiple = await candidate.getAttribute("multiple");
    if (multiple !== null && /png|image|\.pdf/.test(accept)) {
      await candidate.setInputFiles({ name: "testbild.png", mimeType: "image/png", buffer: png });
      done = true; break;
    }
  }
  assert.ok(done, "Datei-Feld für Sitzungsanlagen nicht gefunden");
  await page.getByText("testbild.png").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  const loaded = await page.evaluate(() => [...document.querySelectorAll("img")].filter((i) => i.src.includes("/api/attachments")).map((i) => i.naturalWidth));
  assert.ok(loaded.length && loaded.every((w) => w > 0), `Anlagenbild nicht geladen: ${JSON.stringify(loaded)}`);
});

await step("Im Browserspeicher steht kein Klartext", async () => {
  await page.waitForTimeout(800);
  const found = await page.evaluate(async (marker) => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("protokollpilot-browser"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const read = (store) => new Promise((res) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => res(q.result); });
    const all = [...await read("blobs"), ...await read("meta")];
    const text = all.map((v) => v instanceof Uint8Array ? new TextDecoder("latin1").decode(v) : JSON.stringify(v)).join("\n");
    return { marker: text.includes(marker), name: text.includes("Musterfrau"), count: all.length };
  }, MARKER);
  assert.equal(found.marker, false, "Testinhalt im Klartext gefunden");
  assert.equal(found.name, false, "Profilname im Klartext gefunden");
  assert.ok(found.count >= 3);
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  assert.ok(!storage.includes(MARKER));
});

await step("Word-Export erzeugt eine Datei", async () => {
  await page.getByRole("button", { name: /Protokoll/ }).first().click();
  const button = page.getByRole("button", { name: /Word/ }).first();
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), button.click()]);
  const path = await download.path();
  assert.ok(readFileSync(path).subarray(0, 2).toString() === "PK", "keine DOCX-Datei");
});

await step("Auszug nach § 34 Abs. 2 enthält nur ausgewählte TOPs", async () => {
  await page.evaluate(() => {
    window.__printed = [];
    window.open = () => ({ document: { write: (h) => window.__printed.push(h), close() {}, querySelectorAll: () => [], images: [] }, focus() {}, print() {} });
  });
  const extract = async (tops, discussion) => {
    await page.getByRole("button", { name: "Auszug (§ 34 Abs. 2)" }).click();
    const dialog = page.getByRole("dialog", { name: /Auszug/ });
    for (const t of tops) await dialog.getByLabel(new RegExp(`^TOP ${t} `)).check();
    if (discussion) await dialog.getByLabel(/Diskussion und Wortbeiträge/).check();
    await dialog.getByRole("button", { name: /Auszug als PDF/ }).click();
    await page.waitForFunction(() => window.__printed.length > 0);
    return page.evaluate(() => window.__printed.pop());
  };
  const only2 = await extract([2], false);
  assert.match(only2, /Auszug aus der Sitzungsniederschrift/);
  assert.match(only2, /TOP 2/);
  assert.doesNotMatch(only2, /TOP 1</);
  assert.ok(!only2.includes(MARKER), "Auszug enthält Inhalt aus anderem TOP");
  assert.ok(!only2.includes("Anwesend gesamt"), "Auszug enthält Anwesenheit");
  assert.ok(!only2.includes("Gespräche außerhalb der Tagesordnung"));
  const top1 = await extract([1], false);
  assert.ok(!top1.includes(MARKER), "Diskussion trotz Abwahl enthalten");
  const top1Discussion = await extract([1], true);
  assert.ok(top1Discussion.includes(MARKER), "Diskussion fehlt");
});

await step("Vertraulicher TOP nach § 79: Markierung und Warnung vor dem Druck", async () => {
  await page.getByRole("button", { name: /^.?\s*Sitzung$/ }).first().click();
  const toggle = page.getByLabel(/Vertraulich nach § 79 BetrVG/);
  await toggle.check();
  await page.locator(".agendaList .confidentialTag").first().waitFor();
  await page.getByRole("button", { name: /Protokoll/ }).first().click();
  await page.locator(".paper .confidentialNote").first().waitFor();
  await page.evaluate(() => { window.__printed = []; });
  const messages = [];
  page.once("dialog", (d) => { messages.push(d.message()); d.dismiss(); });
  await page.getByRole("button", { name: /Als PDF speichern/ }).click();
  await page.waitForTimeout(300);
  assert.match(messages[0] || "", /§ 79 BetrVG/);
  assert.equal(await page.evaluate(() => window.__printed.length), 0, "Druck trotz Abbruch");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Als PDF speichern/ }).click();
  await page.waitForFunction(() => window.__printed.length > 0);
  assert.match(await page.evaluate(() => window.__printed.pop()), /Geheimhaltungspflicht nach § 79 BetrVG/);
  await page.getByRole("button", { name: /^.?\s*Sitzung$/ }).first().click();
  await page.getByLabel(/Vertraulich nach § 79 BetrVG/).uncheck();
});

await step("Sitzung abschließen zeigt offene Punkte und fragt die Endzeit ab", async () => {
  await page.getByRole("button", { name: "Sitzung abschließen" }).click();
  const dialog = page.getByRole("dialog", { name: "Sitzung abschließen" });
  await dialog.waitFor();
  await dialog.getByText(/Punkte? (ist|sind) noch offen/).waitFor();
  await dialog.getByText("Die rechtzeitige Einladung mit Tagesordnung ist nicht bestätigt.").waitFor();
  const end = await dialog.getByLabel("Ende der Sitzung").inputValue();
  if (!/^\d{2}:\d{2}$/.test(end)) throw new Error(`Endzeit unerwartet: ${end}`);
  await dialog.getByRole("button", { name: "Trotzdem abschließen" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Sitzung abschließen" }).click();
  await dialog.getByRole("button", { name: "Zurück zur Sitzung" }).click();
  await dialog.waitFor({ state: "detached" });
});

await step("TOP entfernen fragt nach und lässt sich rückgängig machen", async () => {
  await page.locator("button.addTop").click();
  const title = page.getByLabel("Titel des Tagesordnungspunkts");
  await title.fill("Löschprobe");
  const count = () => page.locator(".agendaList", { hasText: "Löschprobe" }).count();
  let message = "";
  page.once("dialog", (d) => { message = d.message(); d.dismiss(); });
  await page.getByRole("button", { name: "TOP entfernen" }).click();
  if (!message.includes("Löschprobe entfernen?")) throw new Error(`Rückfrage fehlt: ${message}`);
  if ((await count()) === 0) throw new Error("TOP trotz Abbruch entfernt");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "TOP entfernen" }).click();
  await page.locator(".undoBar").getByText(/Löschprobe entfernt/).waitFor();
  await page.waitForFunction(() => !document.querySelector(".agendaList")?.textContent?.includes("Löschprobe"));
  await page.locator(".undoBar").getByRole("button", { name: "Rückgängig" }).click();
  await page.locator(".agendaList", { hasText: "Löschprobe" }).waitFor();
  await page.locator(".undoBar").waitFor({ state: "detached" });
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "TOP entfernen" }).click();
  await page.waitForFunction(() => !document.querySelector(".agendaList")?.textContent?.includes("Löschprobe"));
  await page.locator(".agendaList button").first().click();
});

await step("Beschlussregister zeigt Beschlüsse mit Umsetzung und Frist", async () => {
  await page.getByRole("button", { name: /^.?\s*Sitzung$/ }).first().click();
  await page.getByPlaceholder("Exakten Wortlaut des Beschlusses eintragen …").fill("Der Betriebsrat beschließt das Testvorhaben.");
  await page.locator(".moreMenu > summary").click();
  await page.getByRole("button", { name: "Zwischenspeichern" }).click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /Beschlüsse$/ }).click();
  const item = page.getByRole("article", { name: /Beschluss TOP 1 vom/ });
  await item.getByText("Der Betriebsrat beschließt das Testvorhaben.").waitFor({ timeout: 10000 });
  await item.getByLabel("Umsetzung").selectOption("in Arbeit");
  await item.getByLabel("Frist").fill("2020-01-01");
  await item.getByText("Frist überschritten").waitFor();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: /Archiv$/ }).click();
  await page.getByRole("button", { name: /Beschlüsse$/ }).click();
  const again = page.getByRole("article", { name: /Beschluss TOP 1 vom/ });
  await again.getByText("Frist überschritten").waitFor({ timeout: 10000 });
  assert.equal(await again.getByLabel("Umsetzung").inputValue(), "in Arbeit");
  await page.getByLabel("Status").selectOption("erledigt");
  await page.getByText("Keine Beschlüsse für diese Auswahl.").waitFor();
});

await step("Namen pseudonymisieren ersetzt Namen nach Vorschau", async () => {
  await page.getByRole("button", { name: /^.?\s*Sitzung$/ }).first().click();
  const decision = page.getByPlaceholder("Exakten Wortlaut des Beschlusses eintragen …");
  await decision.fill("Frau Erika Beispiel stimmt zu, Herr Beispiel auch.");
  const open = page.getByRole("button", { name: "‹ Assistent öffnen" });
  if (await open.count()) await open.click();
  await page.getByRole("button", { name: "Namen pseudonymisieren …" }).click();
  const dialog = page.getByRole("dialog", { name: "Namen pseudonymisieren" });
  await dialog.getByLabel("Platzhalter für Erika Beispiel").waitFor();
  await dialog.getByRole("button", { name: "Namen ersetzen" }).click();
  await dialog.getByRole("cell", { name: "Erika Beispiel" }).waitFor();
  await dialog.getByRole("button", { name: "Fertig" }).click();
  assert.equal(await decision.inputValue(), "Frau Person A stimmt zu, Herr Person A auch.");
});

await step("Ordnersicherung ist verschlüsselt und lässt sich wieder öffnen", async () => {
  await page.evaluate(() => {
    window.__backupFiles = {};
    window.showDirectoryPicker = async () => ({
      name: "Testordner",
      getFileHandle: async (name) => ({
        createWritable: async () => {
          let data = "";
          return { write: async (d) => { data += d; }, close: async () => { window.__backupFiles[name] = data; }, abort: async () => {} };
        },
      }),
    });
  });
  await page.getByRole("button", { name: /Datenschutz/ }).first().click();
  await page.getByRole("button", { name: /Ordner auswählen und starten/ }).click();
  await page.getByText(/Datei gesichert um/).waitFor({ timeout: 15000 });
  const files = await page.evaluate(() => window.__backupFiles);
  const [name, content] = Object.entries(files)[0];
  assert.match(name, /\.ppsicherung\.json$/);
  assert.equal(JSON.parse(content).format, "protokollpilot-ordnersicherung-verschluesselt");
  assert.ok(!content.includes(MARKER), "Ordnersicherung enthält Klartext");
  await page.getByText("Sicherungsdatei öffnen").click();
  await page.getByLabel("Sicherungsdatei").setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(content) });
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Entschlüsseln und herunterladen" }).click()]);
  const { readFileSync: read } = await import("node:fs");
  const plain = read(await dl.path(), "utf8");
  assert.equal(JSON.parse(plain).format, "protokollpilot-backup");
  assert.ok(plain.includes(MARKER));
  await page.getByRole("button", { name: "Stoppen" }).click();
});

await step("Wissensbestand: Unterlagen lokal einlesen, Regeln, Vault-Export", async () => {
  const KMARK = "WISSEN-GEHEIM-0815";
  const pdfPage = await ctx.newPage();
  await pdfPage.setContent(`<h1>Mitbestimmung</h1><p>${KMARK} Paragraf 87 Absatz 1</p><p style="page-break-before:always">Zweite Seite Arbeitszeit</p>`);
  const pdf = await pdfPage.pdf({ format: "A4" });
  await pdfPage.close();
  await page.getByRole("button", { name: /Wissensbestand/ }).click();
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "wissen-e2e-"));
  const notiz = join(dir, "Notiz.md");
  writeFileSync(notiz, "# Notiz\n\n## Abschnitt A\n\nInhalt");
  const confirm = async (summary, count) => {
    const box = page.getByLabel("Prüfung vor dem Einlesen");
    await box.getByText(summary).waitFor({ timeout: 10000 });
    await box.getByRole("button", { name: `${count} Datei(en) einlesen` }).click();
  };
  const fileAt = (name, data) => { const f = join(dir, name); writeFileSync(f, data); return f; };
  await page.getByLabel("Dateien wählen").setInputFiles([
    fileAt("Mitbestimmung.pdf", pdf),
    notiz,
    fileAt("Setup.exe", "MZ"),
    fileAt("Plan.xlsx", readFileSync(new URL("../fixtures/beispiel.xlsx", import.meta.url))),
  ]);
  await confirm("Neu: 3 · Geändert: 0 · Bereits vorhanden: 0 · Kein Dokument: 1", 3);
  await page.getByText("Übernommen: Plan.xlsx").waitFor({ timeout: 20000 });
  await page.getByText("Übernommen: Mitbestimmung.pdf").waitFor({ timeout: 20000 });
  await page.getByText("Übernommen: Notiz.md").waitFor();
  // Gleiche Datei erneut gewählt: wird vor dem Einlesen als vorhanden erkannt.
  await page.getByLabel("Dateien wählen").setInputFiles([notiz]);
  await page.getByText("Alle gewählten Dateien sind bereits im Wissensbestand – nichts einzulesen.").waitFor({ timeout: 10000 });
  await page.getByLabel("Prüfung vor dem Einlesen").getByRole("button", { name: "Abbrechen" }).click();
  // Geänderte Datei und neue (kaputte) Datei.
  writeFileSync(notiz, "# Notiz\n\n## Abschnitt A\n\nInhalt, ergänzt");
  await page.getByLabel("Dateien wählen").setInputFiles([
    notiz,
    fileAt("Kaputt.pdf", "%PDF-1.7 kaputt"),
  ]);
  await confirm("Neu: 1 · Geändert: 1 · Bereits vorhanden: 0 · Kein Dokument: 0", 2);
  await page.getByText("Aktualisiert: Notiz.md").waitFor({ timeout: 10000 });
  await page.getByText(/Fehler: Kaputt\.pdf/).waitFor({ timeout: 10000 });
  await page.getByLabel("Dateien wählen").setInputFiles([{ name: "BV.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: readFileSync(new URL("../fixtures/beispiel.docx", import.meta.url)) }]);
  await confirm("Neu: 1", 1);
  await page.getByText("Übernommen: BV.docx").waitFor({ timeout: 20000 });
  await page.getByText(/Unterlagen \(4, davon 4 für den Agenten freigegeben\)/).waitFor();
  // Doppelte Unterlagen: freigegebene Kopie „Notiz (1).md“ und personenbezogene Kopie einlesen, dann aufräumen.
  await page.getByLabel("Dateien wählen").setInputFiles([fileAt("Notiz (1).md", readFileSync(notiz))]);
  await confirm("Neu: 1", 1);
  await page.getByText("Übernommen: Notiz (1).md").waitFor({ timeout: 10000 });
  await page.getByLabel(/personenbezogene Daten/).check();
  await page.getByLabel("Dateien wählen").setInputFiles([fileAt("Notiz Kopie.md", readFileSync(notiz))]);
  await confirm("Neu: 1", 1);
  await page.getByText("Übernommen: Notiz Kopie.md").waitFor({ timeout: 10000 });
  await page.getByLabel(/personenbezogene Daten/).uncheck();
  await page.getByText(/Unterlagen \(6, davon 5 für den Agenten freigegeben\)/).waitFor();
  await page.getByRole("button", { name: "Doppelte Unterlagen suchen" }).click();
  const dupBox = page.getByLabel("Doppelte Unterlagen");
  await dupBox.getByText(/wird gelöscht – Notiz Kopie\.md · nicht freigegeben/).waitFor();
  await dupBox.getByText(/bleibt – Notiz\.md · freigegeben/).waitFor();
  await dupBox.getByText(/bleibt – Notiz \(1\)\.md · freigegeben/).waitFor();
  await dupBox.getByLabel(/Auch doppelte freigegebene Kopien löschen/).check();
  await dupBox.getByRole("button", { name: "2 Kopie(n) löschen" }).waitFor();
  await dupBox.getByLabel(/Auch doppelte freigegebene Kopien löschen/).uncheck();
  await dupBox.getByRole("button", { name: "1 Kopie(n) löschen" }).click();
  await page.getByText("1 doppelte Kopie(n) gelöscht.").waitFor();
  await page.getByText(/Unterlagen \(5, davon 5 für den Agenten freigegeben\)/).waitFor();
  await page.getByRole("button", { name: "Doppelte Unterlagen suchen" }).click();
  await dupBox.getByText(/Alle doppelten Einträge sind freigegeben/).waitFor();
  await dupBox.getByLabel(/Auch doppelte freigegebene Kopien löschen/).check();
  await dupBox.getByRole("button", { name: "1 Kopie(n) löschen" }).click();
  await page.getByText(/Unterlagen \(4, davon 4 für den Agenten freigegeben\)/).waitFor();
  await page.getByRole("button", { name: "Doppelte Unterlagen suchen" }).click();
  await page.getByText("Keine doppelten Unterlagen gefunden.").waitFor();
  await page.getByRole("button", { name: "Mitbestimmung" }).click();
  await page.getByText(/## Seite 2/).waitFor();
  await page.getByText(new RegExp(KMARK)).first().waitFor();
  const rules = page.getByLabel("Regeldatei");
  await rules.fill((await rules.inputValue()) + "\n## 6. Testregel\n");
  await page.getByRole("button", { name: "Regeln speichern" }).click();
  await page.waitForTimeout(500);
  const plain = await page.evaluate(async (marker) => {
    const db = await new Promise((res) => { const r = indexedDB.open("protokollpilot-browser"); r.onsuccess = () => res(r.result); });
    const all = await new Promise((res) => { const q = db.transaction("blobs").objectStore("blobs").getAll(); q.onsuccess = () => res(q.result); });
    return all.some((v) => new TextDecoder("latin1").decode(v).includes(marker) || new TextDecoder("latin1").decode(v).includes("Testregel"));
  }, KMARK);
  assert.equal(plain, false, "Wissensbestand im Klartext gespeichert");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Vault als Zip herunterladen" }).click()]);
  const zipPath = await dl.path();
  const { execFileSync } = await import("node:child_process");
  const list = execFileSync("unzip", ["-Z1", zipPath]).toString();
  assert.match(list, /ProtokollPilot-Wissen\/00 Regeln für den KI-Agenten\.md/);
  assert.match(list, /ProtokollPilot-Wissen\/Unterlagen\/Mitbestimmung\.md/);
  const md = execFileSync("unzip", ["-p", zipPath, "ProtokollPilot-Wissen/Unterlagen/Mitbestimmung.md"]).toString();
  assert.match(md, /quelle: "Mitbestimmung\.pdf"/);
  assert.match(md, new RegExp(KMARK));
  assert.match(execFileSync("unzip", ["-p", zipPath, "ProtokollPilot-Wissen/00 Regeln für den KI-Agenten.md"]).toString(), /Testregel/);
});

await step("KI-Agent: Fundstellen mit Quelle, Wissenslücke, Internet nur nach Freigabe", async () => {
  await page.getByRole("button", { name: /KI-Agent$/ }).first().click();
  const model = page.getByLabel("Sprachmodell");
  await model.getByText(/WebGPU|Erkannt:/).waitFor({ timeout: 20000 });
  const frage = page.getByLabel("Deine Frage");
  await frage.fill("Was gilt zur Arbeitszeit?");
  await page.getByRole("button", { name: "Fragen", exact: true }).click();
  await page.getByText("Es ist kein Sprachmodell gestartet.").waitFor({ timeout: 20000 });
  await page.getByText("[Quelle: Mitbestimmung, Seite 2]").first().waitFor();
  await frage.fill("Welche Frist gilt zur Arbeitszeit?");
  await page.getByRole("button", { name: "Fragen", exact: true }).click();
  await page.getByText("Fristen berechnet der Agent nicht.", { exact: false }).first().waitFor({ timeout: 20000 });
  await frage.fill("Wie hoch ist die Pendlerpauschale?");
  await page.getByRole("button", { name: "Fragen", exact: true }).click();
  await page.getByText(/Der Wissensbestand enthält dazu keine Antwort\. Es fehlt: .*Darf ich dazu im Internet recherchieren\?/).waitFor();
  // Ohne Freigabe wird nichts geöffnet; mit Freigabe nur der bestätigte Suchbegriff.
  await page.evaluate(() => { window.__opened = []; window.open = (url) => { window.__opened.push(String(url)); return null; }; });
  await page.getByRole("button", { name: "Ja, Internetrecherche freigeben" }).click();
  await page.getByRole("button", { name: "Nein, nicht suchen" }).click();
  assert.deepEqual(await page.evaluate(() => window.__opened), []);
  await page.getByRole("button", { name: "Ja, Internetrecherche freigeben" }).click();
  await page.getByLabel(/Suchbegriff/).fill("Pendlerpauschale 2026");
  await page.getByRole("button", { name: "Suche in neuem Tab öffnen" }).click();
  await page.getByText(/Internetrecherche freigegeben am .* „Pendlerpauschale 2026“/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__opened), ["https://duckduckgo.com/?q=Pendlerpauschale%202026"]);
  const plain = await page.evaluate(async () => {
    const db = await new Promise((res) => { const r = indexedDB.open("protokollpilot-browser"); r.onsuccess = () => res(r.result); });
    const all = await new Promise((res) => { const q = db.transaction("blobs").objectStore("blobs").getAll(); q.onsuccess = () => res(q.result); });
    return all.some((v) => new TextDecoder("latin1").decode(v).includes("Pendlerpauschale"));
  });
  assert.equal(plain, false, "Agent-Verlauf im Klartext gespeichert");
});

await step("Zweiter Tab wird abgewiesen", async () => {
  const other = await ctx.newPage();
  watch(other);
  await other.goto(BASE);
  await other.getByText("Die App ist bereits geöffnet").waitFor({ timeout: 10000 });
  await other.close();
});

await step("Sperren, falsche und richtige Passphrase, Archiv", async () => {
  await page.getByRole("button", { name: /Sperren/ }).click();
  await page.getByRole("heading", { name: "Tresor entsperren" }).waitFor({ timeout: 15000 });
  await page.getByLabel("Passphrase").fill("falsch-falsch-falsch");
  await page.getByRole("button", { name: "Entsperren" }).click();
  await page.getByText(/Passphrase falsch/).waitFor({ timeout: 15000 });
  await page.getByLabel("Passphrase").fill(PASS);
  await page.getByRole("button", { name: "Entsperren" }).click();
  await page.getByRole("button", { name: /Archiv öffnen/ }).click();
  await page.getByText("Alle Sitzungen auf einen Blick").waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  const body = await page.locator("body").innerText();
  if (process.env.DEBUG) console.log(body);
  assert.ok(/Entwurf/.test(body), "Sitzung nicht im Archiv");
});

let backupPath;
await step("Verschlüsselte Sicherung herunterladen", async () => {
  await page.getByRole("button", { name: /Datenschutz/ }).first().click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Sicherung herunterladen" }).click()]);
  backupPath = await download.path();
  const text = readFileSync(backupPath, "utf8");
  assert.ok(text.includes("protokollpilot-sicherung"));
  assert.ok(!text.includes(MARKER) && !text.includes("Musterfrau"), "Sicherung enthält Klartext");
});

await step("Texterkennung läuft lokal (Tesseract, CSP)", async () => {
  await page.getByRole("button", { name: /^▤\s*Sitzung$|Sitzung$/ }).first().click().catch(() => {});
  await page.getByRole("button", { name: /Papiernotizen einlesen/ }).first().click();
  const png = await pngWithText("Betriebsrat Sitzung");
  await page.locator('.handwritingModal input[type="file"]').setInputFiles({ name: "notiz.png", mimeType: "image/png", buffer: png });
  const start = page.getByRole("button", { name: /Text erkennen|Erkennung starten|erkennen/i }).first();
  if (await start.count()) await start.click().catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll(".handwritingModal textarea")].some((t) => /Betriebsrat/i.test(t.value)), null, { timeout: 90000 });
  const recognized = await page.locator(".handwritingModal textarea").first().inputValue();
  assert.match(recognized, /Betriebsrat\s+Sitzung/i, `OCR-Ergebnis: ${recognized}`);
  await page.locator(".handwritingModal .modalHead button").click();
});

await step("Sicherung in frischem Browser einspielen", async () => {
  const fresh = await browser.newContext();
  const p = await fresh.newPage();
  watch(p);
  await p.goto(BASE);
  await p.getByRole("button", { name: /vorhandene Sicherung einspielen/ }).click();
  await p.getByLabel("Sicherungsdatei").setInputFiles(backupPath);
  await p.getByLabel("Passphrase").fill(PASS);
  await p.getByRole("button", { name: "Sicherung einspielen" }).click();
  await p.getByRole("button", { name: /Archiv öffnen/ }).click();
  await p.getByText(/Entwurf/).first().waitFor({ timeout: 10000 });
  await p.getByRole("button", { name: /Öffnen/ }).first().click();
  await p.getByText(MARKER).first().waitFor({ timeout: 10000 });
  await p.getByRole("button", { name: /Wissensbestand/ }).click();
  await p.getByText(/Unterlagen \(4, davon 4 für den Agenten freigegeben\)/).waitFor({ timeout: 10000 });
  assert.match(await p.getByLabel("Regeldatei").inputValue(), /Testregel/);
  await fresh.close();
});

await step("Keine Verbindung nach außen, keine API-Anfrage an den Server", async () => {
  assert.deepEqual(external, [], `Externe Anfragen: ${external.join(", ")}`);
  assert.deepEqual(apiToServer, [], `API-Anfragen erreichten den Server: ${apiToServer.join(", ")}`);
  assert.deepEqual(errors, [], `Seitenfehler: ${errors.join(" | ")}`);
});

await browser.close();
console.log(results.join("\n"));
