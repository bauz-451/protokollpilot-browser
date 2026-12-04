/**
 * Hilfe beim Pseudonymisieren (V7): Personennamen in Notizen finden und durch
 * Platzhalter wie „Person A“ ersetzen. Die Zuordnung wird nicht gespeichert.
 */
const TITLE = /\b(?:Herr|Herrn|Frau|Kollege|Kollegen|Kollegin|Dr\.)\s+((?:[A-ZÄÖÜ][a-zäöüß]+(?:-[A-ZÄÖÜ][a-zäöüß]+)?\s+)?[A-ZÄÖÜ][a-zäöüß]+(?:-[A-ZÄÖÜ][a-zäöüß]+)?)/g;
/** Platzhalter und Sammelbegriffe, die keine Namen sind. */
const NOT_NAMES = new Set(["Person", "Mitglied", "Ein Mitglied", "Vorsitz", "Vorsitzende", "Vorsitzender", "Protokollführung", "Arbeitgeber", "Betriebsrat", "Gast", "Gäste"]);

export const plainText = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

/** Namensvorschläge: bekannte Sprecher und Namen nach Anrede (Herr, Frau, Kollegin …). */
export function findNameCandidates(texts: string[], knownPeople: string[]) {
  const found = new Map<string, number>();
  const add = (name: string) => {
    const n = name.trim().replace(/\s+/g, " ");
    if (n.length < 2 || NOT_NAMES.has(n) || /^Person [A-Z]{1,2}$/.test(n)) return;
    found.set(n, (found.get(n) || 0) + 1);
  };
  knownPeople.forEach(add);
  for (const text of texts) for (const m of plainText(text).matchAll(TITLE)) add(m[1]);
  // Ein Nachname allein („Herr Beispiel“) gehört zum vollen Namen („Erika Beispiel“) und wird mit ihm ersetzt.
  const surnames = new Set([...found.keys()].filter((n) => n.includes(" ")).map((n) => n.split(" ").pop()));
  return [...found.keys()].filter((n) => n.includes(" ") || !surnames.has(n)).sort((a, b) => a.localeCompare(b, "de"));
}

/** Platzhalter A, B, …, Z, AA, AB … */
export function alias(index: number) {
  let n = index, s = "";
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return `Person ${s}`;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type NameMap = { name: string; alias: string }[];

/**
 * Ersetzt ganze Namen (längste zuerst). Bei einem zweiteiligen Namen wird auch
 * der Nachname allein ersetzt („Frau Musterfrau“). In HTML nur im Text, nie in Tags.
 */
export function replaceNames(text: string, map: NameMap, html = false) {
  const pairs: [string, string][] = [];
  for (const { name, alias: a } of map) {
    const n = name.trim();
    if (!n || !a.trim()) continue;
    pairs.push([n, a.trim()]);
    const parts = n.split(/\s+/);
    if (parts.length > 1 && parts[parts.length - 1].length > 2) pairs.push([parts[parts.length - 1], a.trim()]);
  }
  if (!pairs.length || !text) return text;
  pairs.sort((x, y) => y[0].length - x[0].length);
  const variants = (s: string) => (html ? [s, escapeHtml(s)] : [s]);
  const lookup = new Map<string, string>();
  for (const [n, a] of pairs) for (const v of variants(n)) if (!lookup.has(v)) lookup.set(v, html ? escapeHtml(a) : a);
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...lookup.keys()].map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const swap = (chunk: string) => chunk.replace(pattern, (m) => lookup.get(m) ?? m);
  return html ? text.split(/(<[^>]*>)/).map((part) => (part.startsWith("<") ? part : swap(part))).join("") : swap(text);
}
