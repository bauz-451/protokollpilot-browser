/**
 * Sprachmodell im Browser (WebLLM, WebGPU).
 *
 * Datenschutz: Die App lädt das Modell ausschließlich aus dem Browser-Cache.
 * Heruntergeladen wird es nur auf der eigenen Download-Seite (modell.html),
 * deren Sicherheitsrichtlinie als einzige Verbindungen zu Hugging Face und
 * GitHub (Modell-Bibliothek) erlaubt. Die App selbst kann weiterhin keine
 * Verbindung nach außen aufbauen (connect-src 'self'); das Modell läuft im
 * Hauptfenster, damit diese Richtlinie auch für das Modell gilt.
 */
import { type MLCEngine, type ModelRecord, CreateMLCEngine, hasModelInCache, prebuiltAppConfig } from "@mlc-ai/web-llm";
import { type Hardware, type ModelBase, MODELS, isGpuLost, modelId } from "./core";

export function modelRecord(id: string): ModelRecord {
  const record = prebuiltAppConfig.model_list.find((m) => m.model_id === id);
  if (!record) throw new Error(`Modell ${id} ist in dieser Version nicht verfügbar.`);
  return record;
}

export const appConfig = () => ({ ...prebuiltAppConfig, model_list: MODELS.flatMap((m) => [modelId(m.id, true), modelId(m.id, false)]).map(modelRecord) });

/** Erkennt Grafikkarte und Arbeitsspeicher über WebGPU (ohne Netzwerk). */
export async function detectHardware(): Promise<Hardware> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<GPUAdapterLike | null> } }).gpu;
  const memoryGB = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const empty: Hardware = { webgpu: false, vendor: "", architecture: "", description: "", f16: false, memoryGB, maxBufferMB: 0 };
  if (!gpu) return empty;
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return empty;
    const info = adapter.info || {};
    return {
      webgpu: true,
      vendor: info.vendor || "",
      architecture: info.architecture || "",
      description: info.description || "",
      f16: adapter.features.has("shader-f16"),
      memoryGB,
      maxBufferMB: Math.round(Number(adapter.limits.maxBufferSize || 0) / 1048576),
    };
  } catch {
    return empty;
  }
}

type GPUAdapterLike = { info?: { vendor?: string; architecture?: string; description?: string }; features: Set<string>; limits: { maxBufferSize?: number } };

/** Liegt das Modell vollständig im Browser-Cache? */
export async function isModelCached(id: string) {
  try { return await hasModelInCache(id, appConfig()); } catch { return false; }
}

export async function cachedModels(f16: boolean) {
  const out: ModelBase[] = [];
  for (const m of MODELS) if (await isModelCached(modelId(m.id, f16))) out.push(m.id);
  return out;
}

let engine: MLCEngine | null = null;
let loadedId = "";

export function loadedModel() { return engine ? loadedId : ""; }

/** Lädt das Modell aus dem Cache in die Grafikkarte. Fehlt es im Cache, wird nichts heruntergeladen. */
export async function loadModel(id: string, progress: (text: string, fraction: number) => void) {
  if (engine && loadedId === id) return;
  if (!(await isModelCached(id))) throw new Error("Das Modell ist noch nicht heruntergeladen. Bitte zuerst über „Modell herunterladen“ laden.");
  await unloadModel();
  try {
    engine = await CreateMLCEngine(id, { appConfig: appConfig(), initProgressCallback: (r) => progress(r.text, r.progress) });
    loadedId = id;
  } catch (error) {
    engine = null;
    loadedId = "";
    if (isGpuLost(error)) throw new GpuLostError(id);
    throw error;
  }
}

export async function unloadModel() {
  if (engine) { try { await engine.unload(); } catch { /* bereits entladen */ } }
  engine = null;
  loadedId = "";
}

/** Die Grafikkarte hat das Modell verloren (meist zu wenig Grafikspeicher oder Zeitlimit des Treibers). */
export class GpuLostError extends Error {
  constructor(public modelId: string) {
    super("Die Grafikkarte hat das Sprachmodell abgebrochen – meist reicht der Grafikspeicher für dieses Modell nicht. Das Modell wurde beendet. Bitte ein kleineres Modell starten.");
    this.name = "GpuLostError";
  }
}

/** Nach einem Abbruch: Engine verwerfen, damit ein neuer Start sauber beginnt. */
async function resetAfterLoss() {
  const lost = loadedId;
  const old = engine;
  engine = null;
  loadedId = "";
  if (old) { try { await old.unload(); } catch { /* Gerät bereits verloren */ } }
  return lost;
}

/** Fragt das Modell; gibt Teiltexte während der Erzeugung weiter. */
export async function generate(messages: { role: "system" | "user"; content: string }[], onText: (text: string) => void) {
  if (!engine) throw new Error("Kein Modell geladen.");
  try {
    return await run(engine, messages, onText);
  } catch (error) {
    // Nach jedem Fehler die Engine verwerfen; ein neuer Start ist schneller als ein halb kaputter Zustand.
    const lost = await resetAfterLoss();
    if (isGpuLost(error)) throw new GpuLostError(lost);
    throw new Error(`Die Antwort konnte nicht erstellt werden (${error instanceof Error ? error.message : String(error)}). Das Modell wurde beendet; bitte erneut starten.`);
  }
}

async function run(current: MLCEngine, messages: { role: "system" | "user"; content: string }[], onText: (text: string) => void) {
  const stream = await current.chat.completions.create({
    messages,
    stream: true,
    temperature: 0.1,
    max_tokens: 700,
    extra_body: { enable_thinking: false },
  });
  let text = "";
  for await (const chunk of stream) {
    text += chunk.choices[0]?.delta?.content || "";
    onText(text);
  }
  return text;
}

export function interrupt() { engine?.interruptGenerate(); }
