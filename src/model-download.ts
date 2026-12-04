/**
 * Download-Seite für das Sprachmodell (modell.html). Lädt das gewählte Modell
 * über WebLLM in den Browser-Cache, prüft dabei, dass es auf der Grafikkarte
 * startet, und entlädt es wieder. Greift nicht auf den Tresor zu.
 */
import { CreateMLCEngine, deleteModelAllInfoInCache } from "@mlc-ai/web-llm";
import { MODELS, modelId } from "./agent/core";
import { appConfig, detectHardware, isModelCached } from "./agent/engine";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const info = $<HTMLParagraphElement>("info");
const status = $<HTMLParagraphElement>("status");
const startButton = $<HTMLButtonElement>("start");
const deleteButton = $<HTMLButtonElement>("loeschen");
const bar = $<HTMLProgressElement>("balken");

const requested = new URLSearchParams(location.search).get("modell") || "";
const model = MODELS.find((m) => requested === modelId(m.id, true) || requested === modelId(m.id, false));

async function init() {
  if (!model) { info.textContent = "Unbekanntes Modell. Bitte den Download aus der App heraus starten."; return; }
  const hw = await detectHardware();
  if (!hw.webgpu) { info.textContent = "Dieser Browser bietet kein WebGPU. Bitte eine aktuelle Version von Chrome oder Edge verwenden."; return; }
  let space = "";
  try {
    const est = await navigator.storage.estimate();
    if (est.quota && est.usage !== undefined) space = ` Freier Speicher für diese Seite: ca. ${((est.quota - est.usage) / 1e9).toLocaleString("de-DE", { maximumFractionDigits: 1 })} GB.`;
  } catch { /* nicht verfügbar */ }
  info.textContent = `Modell: ${model.label} (${requested}), Download ca. ${model.downloadGB.toLocaleString("de-DE")} GB.${space}`;
  if (await isModelCached(requested)) {
    status.textContent = "Dieses Modell ist bereits heruntergeladen. Du kannst diese Seite schließen und in der App auf „Erneut prüfen“ klicken.";
    deleteButton.hidden = false;
    return;
  }
  startButton.disabled = false;
}

startButton.addEventListener("click", async () => {
  startButton.disabled = true;
  bar.hidden = false;
  try {
    // Speicher als dauerhaft anfordern, damit der Browser das Modell nicht von selbst löscht.
    try { await navigator.storage.persist(); } catch { /* optional */ }
    const engine = await CreateMLCEngine(requested, {
      appConfig: appConfig(),
      initProgressCallback: (r) => { bar.value = r.progress; status.textContent = r.text; },
    });
    await engine.unload();
    bar.value = 1;
    status.textContent = "Fertig: Das Modell ist heruntergeladen und startet auf dieser Grafikkarte. Schließe diese Seite und klicke in der App auf „Erneut prüfen“.";
    deleteButton.hidden = false;
  } catch (error) {
    status.textContent = `Download fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}. Bei Speicherfehlern bitte in der App ein kleineres Modell wählen.`;
    startButton.disabled = false;
  }
});

deleteButton.addEventListener("click", async () => {
  if (!window.confirm("Das Modell vom Gerät löschen? Es muss danach erneut heruntergeladen werden.")) return;
  await deleteModelAllInfoInCache(requested, appConfig());
  deleteButton.hidden = true;
  startButton.disabled = false;
  status.textContent = "Das Modell wurde vom Gerät gelöscht.";
});

void init();
