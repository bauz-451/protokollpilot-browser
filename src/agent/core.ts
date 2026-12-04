/**
 * KI-Agent: reine Hilfsfunktionen ohne Browser-Abhängigkeiten.
 * - Abschnitte der freigegebenen Unterlagen bilden und durchsuchen (BM25)
 * - Anweisung an das Sprachmodell mit nummerierten Quellen
 * - Belege in der Antwort in das Format [Quelle: Dokument, Abschnitt] umwandeln
 * - Modellvorschlag nach erkannter Hardware
 */

export type SourceDoc = { id: string; title: string; markdown: string; agentRelease: boolean };

export type Passage = {
  docId: string;
  docTitle: string;
  /** Abschnitt (Überschrift oder Seite), wie er in der Quellenangabe erscheint. */
  section: string;
  text: string;
};

export type Hit = Passage & { score: number };

const MAX_PASSAGE = 1400;

/** Zerlegt ein Markdown-Dokument in Abschnitte entlang der Überschriften; lange Abschnitte werden geteilt. */
export function passages(doc: SourceDoc): Passage[] {
  const out: Passage[] = [];
  const lines = doc.markdown.replace(/\r\n?/g, "\n").split("\n");
  let section = "Anfang";
  let buffer: string[] = [];
  let first = true;
  const flush = () => {
    const text = buffer.join("\n").trim();
    buffer = [];
    if (!text) return;
    const parts = splitLong(text);
    parts.forEach((part, i) => out.push({ docId: doc.id, docTitle: doc.title, section: parts.length > 1 ? `${section} (Teil ${i + 1})` : section, text: part }));
  };
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      // Die erste H1 ist der Dokumenttitel, kein Abschnitt.
      if (first && h[1] === "#") { first = false; continue; }
      flush();
      section = h[2].trim() || section;
      continue;
    }
    first = false;
    buffer.push(line);
  }
  flush();
  return out;
}

function splitLong(text: string) {
  if (text.length <= MAX_PASSAGE) return [text];
  const parts: string[] = [];
  let current = "";
  for (const para of text.split(/\n{2,}/)) {
    const pieces = para.length > MAX_PASSAGE ? para.match(new RegExp(`[\\s\\S]{1,${MAX_PASSAGE}}(?=\\s|$)|[\\s\\S]{1,${MAX_PASSAGE}}`, "g")) || [para] : [para];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 2 > MAX_PASSAGE) { parts.push(current.trim()); current = ""; }
      current += (current ? "\n\n" : "") + piece;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

const STOP = new Set(("aber alle allem allen aller alles als also am an ander andere anderem anderen anderer anderes auch auf aus bei bin bis bist da damit dann das dass dem den denn der des dessen die dies diese diesem diesen dieser dieses doch dort du durch ein eine einem einen einer eines er es etwas euch für gegen hab habe haben hat hatte hier hin hinter ich ihm ihn ihr ihre im in ist ja jede jedem jeden jeder jedes jetzt kann kein keine können man mein meine mich mir mit muss müssen nach nicht nichts noch nun nur ob oder ohne sehr sein seine sich sie sind so soll sollen sondern über um und uns unser unter vom von vor war waren was weil welche welchem welchen welcher welches wenn wer werden wie wieder will wir wird wo wurde zu zum zur zwar zwischen gibt geben gilt darf dürfen wann warum wieso weshalb bitte sagen erkläre erklären welchen the and of to").split(" "));

/** Wörter für die Suche: klein, ohne Akzente, ohne Füllwörter, mit einfacher Stammformbildung. */
export function terms(text: string): string[] {
  const words = text.toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .match(/[a-z0-9§]+/g) || [];
  return words.filter((w) => w.length > 1 && !STOP.has(w)).map(stem);
}

function stem(word: string) {
  if (/^\d/.test(word) || word.length <= 4) return word;
  for (const suffix of ["ungen", "heiten", "keiten", "ern", "en", "er", "es", "e", "n", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) return word.slice(0, -suffix.length);
  }
  return word;
}

export type Index = { passages: Passage[]; tf: Map<string, number>[]; lengths: number[]; df: Map<string, number>; avgLength: number };

/** Suchindex nur über Unterlagen, die für den Agenten freigegeben sind. */
export function buildIndex(docs: SourceDoc[]): Index {
  const all = docs.filter((d) => d.agentRelease).flatMap(passages);
  const tf: Map<string, number>[] = [];
  const lengths: number[] = [];
  const df = new Map<string, number>();
  for (const p of all) {
    const words = terms(`${p.docTitle} ${p.section} ${p.text}`);
    const counts = new Map<string, number>();
    for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
    for (const w of counts.keys()) df.set(w, (df.get(w) || 0) + 1);
    tf.push(counts);
    lengths.push(words.length);
  }
  const avgLength = lengths.reduce((a, b) => a + b, 0) / (lengths.length || 1);
  return { passages: all, tf, lengths, df, avgLength };
}

/** BM25-Suche. Gibt nur Abschnitte zurück, die mindestens einen Suchbegriff enthalten. */
export function search(index: Index, query: string, limit = 5): Hit[] {
  const q = [...new Set(terms(query))];
  const n = index.passages.length;
  if (!q.length || !n) return [];
  const k1 = 1.4, b = 0.75;
  const scored: Hit[] = [];
  index.passages.forEach((p, i) => {
    let score = 0;
    for (const w of q) {
      const f = index.tf[i].get(w);
      if (!f) continue;
      const df = index.df.get(w) || 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      score += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * index.lengths[i] / (index.avgLength || 1)));
    }
    if (score > 0) scored.push({ ...p, score });
  });
  scored.sort((a, b2) => b2.score - a.score);
  // Schwache Treffer weglassen: unter 35 % des besten Treffers.
  const best = scored[0]?.score || 0;
  return scored.filter((h) => h.score >= best * 0.35).slice(0, limit);
}

/** Anteil der Suchbegriffe, die in den Treffern vorkommen (0 … 1). */
export function coverage(query: string, hits: Hit[]) {
  const q = [...new Set(terms(query))];
  if (!q.length) return 0;
  const found = new Set(hits.flatMap((h) => terms(`${h.docTitle} ${h.section} ${h.text}`)));
  return q.filter((w) => found.has(w)).length / q.length;
}

export function citation(p: Pick<Passage, "docTitle" | "section">) {
  return `[Quelle: ${p.docTitle}, ${p.section}]`;
}

/** Zeichenbudget für Quellen im Kontextfenster (4096 Token, etwa 3 Zeichen je Token im Deutschen). */
export const SOURCE_BUDGET = 6500;

export const NO_ANSWER = "KEINE_ANTWORT";

/** Anweisung an das Sprachmodell: Regeldatei, feste Regeln und nummerierte Quellen. */
export function buildMessages(rules: string, question: string, hits: Hit[]) {
  let used = 0;
  const sources: string[] = [];
  hits.forEach((h, i) => {
    const room = SOURCE_BUDGET - used;
    if (room < 200) return;
    const text = h.text.length > room ? h.text.slice(0, room) + " …" : h.text;
    used += text.length;
    sources.push(`[${i + 1}] Dokument: ${h.docTitle} | Abschnitt: ${h.section}\n${text}`);
  });
  const system = [
    "Du bist der KI-Agent von ProtokollPilot für die Betriebsratsarbeit. Antworte auf Deutsch, sachlich und knapp.",
    "Diese Regeln sind verbindlich:",
    rules.trim().slice(0, 2500),
    "Arbeitsweise:",
    "- Verwende ausschließlich die nummerierten QUELLEN unten. Kein allgemeines Wissen, keine Vermutungen.",
    "- Belege jede inhaltliche Aussage direkt dahinter mit der Nummer der Quelle in eckigen Klammern, z. B. [1] oder [2].",
    "- Zitate nur wörtlich aus den Quellen und in Anführungszeichen.",
    `- Wenn die Quellen die Frage nicht beantworten, antworte nur mit ${NO_ANSWER}: und nenne in einem Satz, welche Angaben fehlen.`,
    "- Schlage keine Internetrecherche selbst vor und gib keine Internetadressen an.",
    "- Berechne niemals Fristen, Fristenden, Termine oder Daten und zähle keine Tage. Gib Fristen nur wörtlich so wieder, wie sie in den Quellen stehen, mit Beleg. Wird nach einem konkreten Fristende gefragt, nenne nur die Fristregel aus der Quelle und sage, dass das Fristende selbst zu berechnen und zu prüfen ist.",
  ].join("\n");
  const user = `QUELLEN:\n\n${sources.join("\n\n")}\n\nFRAGE: ${question}`;
  return [
    { role: "system" as const, content: system },
    { role: "user" as const, content: user },
  ];
}

/** Fragt jemand nach einer Frist oder einem Termin? */
export function isDeadlineQuestion(question: string) {
  return /frist|bis wann|wie lange|wann (endet|läuft|muss|ist)|spätestens|innerhalb (von|einer|eines)|termin|ablauf|verjähr|kündigungs/i.test(question);
}

const DATE = /\b(\d{1,2})\.\s?(\d{1,2})\.(\s?\d{2,4})?(?!\d)|\b\d{4}-\d{2}-\d{2}\b|\b(\d{1,2})\.\s?(januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember)(\s\d{4})?/gi;

/** Daten in der Antwort, die in keiner Quelle stehen – vermutlich vom Modell berechnet. */
export function unsourcedDates(answer: string, sources: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, "");
  const haystack = norm(sources.join(" "));
  const found = answer.match(DATE) || [];
  return [...new Set(found.map((d) => d.trim()))].filter((d) => !haystack.includes(norm(d)));
}

export type CheckedAnswer =
  | { kind: "antwort"; text: string; cited: Hit[]; unbelegt: number; datumUnbelegt: string[] }
  | { kind: "luecke"; missing: string };

/**
 * Wertet die Modellantwort aus: Denk-Abschnitte entfernen, [n] in
 * [Quelle: Dokument, Abschnitt] umwandeln, unbekannte Nummern entfernen und
 * Absätze ohne Beleg zählen. Ohne einen einzigen gültigen Beleg gilt die
 * Antwort als Wissenslücke.
 */
export function checkAnswer(raw: string, hits: Hit[]): CheckedAnswer {
  const text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").trim();
  const gap = text.match(new RegExp(`${NO_ANSWER}:?\\s*([\\s\\S]*)`));
  if (gap || !text) return { kind: "luecke", missing: (gap?.[1] || "").trim() };
  const cited = new Set<number>();
  const replaced = text.replace(/\[(\d+(?:\s*[,;]\s*\d+)*)\]/g, (_, list: string) => {
    const nums = list.split(/[,;]/).map((s) => Number(s.trim())).filter((n) => n >= 1 && n <= hits.length);
    nums.forEach((n) => cited.add(n));
    return nums.map((n) => citation(hits[n - 1])).join(" ");
  }).replace(/[ \t]+\n/g, "\n");
  if (!cited.size) return { kind: "luecke", missing: "" };
  const paragraphs = replaced.split(/\n{2,}|\n(?=[-*•]|\d+\.)/).map((p) => p.trim()).filter((p) => p.length > 40);
  const unbelegt = paragraphs.filter((p) => !p.includes("[Quelle:")).length;
  return { kind: "antwort", text: replaced, cited: [...cited].sort((a, b) => a - b).map((n) => hits[n - 1]), unbelegt, datumUnbelegt: unsourcedDates(text, hits.map((h) => h.text)) };
}

/** Text der Rückfrage, wenn der Wissensbestand keine Antwort enthält (Regel 3). */
export function gapMessage(question: string, missing: string) {
  const what = missing ? missing.replace(/\s+/g, " ").slice(0, 400) : `Angaben zu „${question.trim().slice(0, 160)}“`;
  return `Der Wissensbestand enthält dazu keine Antwort. Es fehlt: ${what} Darf ich dazu im Internet recherchieren?`;
}

/** Sprachmodelle (WebLLM, im Browser). Größe ungefähr in MB Grafikspeicher. */
export const MODELS = [
  { id: "Qwen3.5-9B", label: "Qwen 3.5 9B – beste Antworten", vramMB: 6433, downloadGB: 5 },
  { id: "Qwen3.5-4B", label: "Qwen 3.5 4B – ausgewogen", vramMB: 3868, downloadGB: 2.3 },
  { id: "Qwen3.5-2B", label: "Qwen 3.5 2B – schnell", vramMB: 2245, downloadGB: 1.2 },
  { id: "Qwen3.5-0.8B", label: "Qwen 3.5 0.8B – sehr klein, schwächere Antworten", vramMB: 1629, downloadGB: 0.5 },
] as const;

export type ModelBase = (typeof MODELS)[number]["id"];

export type Hardware = {
  webgpu: boolean;
  vendor: string;
  architecture: string;
  description: string;
  f16: boolean;
  /** Vom Browser gemeldeter Arbeitsspeicher in GB (Chrome meldet höchstens 8). */
  memoryGB?: number;
  maxBufferMB: number;
};

/** Vollständige WebLLM-Modellkennung; ohne 16-Bit-Unterstützung der Grafikkarte die 32-Bit-Variante. */
export function modelId(base: ModelBase, f16: boolean) {
  return `${base}-${f16 ? "q4f16_1" : "q4f32_1"}-MLC`;
}

/** Schlägt nach erkannter Hardware ein Modell vor. */
export function recommend(hw: Hardware): { base: ModelBase | null; reason: string } {
  if (!hw.webgpu) return { base: null, reason: "Dieser Browser bietet kein WebGPU. Bitte eine aktuelle Version von Chrome oder Edge verwenden." };
  const vendor = `${hw.vendor} ${hw.architecture} ${hw.description}`.toLowerCase();
  const dedicated = /nvidia|geforce|rtx|radeon rx|apple|arc a\d/.test(vendor) || (/amd/.test(vendor) && !/vega|integrated|graphics$/.test(vendor));
  const mem = hw.memoryGB ?? 4;
  const name = [hw.vendor, hw.description || hw.architecture].filter(Boolean).join(" ") || "unbekannte Grafikkarte";
  if (dedicated && mem >= 8 && hw.maxBufferMB >= 2000) return { base: "Qwen3.5-4B", reason: `Erkannt: ${name}, mindestens ${mem} GB Arbeitsspeicher. Das 4B-Modell passt sicher; das 9B-Modell geht nur mit mindestens 8 GB Grafikspeicher.` };
  if (mem >= 8) return { base: "Qwen3.5-2B", reason: `Erkannt: ${name} (vermutlich im Prozessor eingebaut), mindestens ${mem} GB Arbeitsspeicher. Das 2B-Modell läuft hier flüssig; 4B ist möglich, aber langsamer.` };
  if (mem >= 4) return { base: "Qwen3.5-2B", reason: `Erkannt: ${name}, etwa ${mem} GB Arbeitsspeicher. Das 2B-Modell ist die sichere Wahl.` };
  return { base: "Qwen3.5-0.8B", reason: `Erkannt: ${name}, wenig Arbeitsspeicher. Nur das kleinste Modell ist zu empfehlen.` };
}

/** Erkennt Fehlermeldungen, die einen Abbruch der Grafikkarte (WebGPU-Gerät verloren) bedeuten. */
export function isGpuLost(error: unknown) {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /instance reference|device (was )?lost|device is lost|gpudevice|out of memory|\boom\b|DeviceLostError|external instance/i.test(text);
}

