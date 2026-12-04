/**
 * Prüfliste nach § 34 BetrVG (Sitzungsniederschrift) für die Zeit nach der Sitzung.
 * Erfasst werden nur Ja/Nein-Angaben, keine Namen (Datensparsamkeit).
 */
export type Objections = "offen" | "keine" | "beigefuegt";

export type Formalities = {
  /** § 34 Abs. 1 Satz 2: Unterschrift des Vorsitzenden. */
  signedChair: boolean;
  /** § 34 Abs. 1 Satz 2: Unterschrift eines weiteren Mitglieds. */
  signedMember: boolean;
  /** § 34 Abs. 1 Satz 3: eigenhändig geführte Anwesenheitsliste beigefügt. */
  attendanceList: boolean;
  /** Hat jemand per Video- oder Telefonkonferenz teilgenommen? */
  remoteParticipants: boolean;
  /** § 34 Abs. 1 Satz 4 und 5: Bestätigungen in Textform beigefügt. */
  remoteConfirmations: boolean;
  /** Haben Arbeitgeber oder Gewerkschaftsbeauftragte teilgenommen? */
  externalParticipants: boolean;
  /** § 34 Abs. 2 Satz 1: Abschrift des entsprechenden Teils ausgehändigt. */
  extractHandedOver: boolean;
  /** § 34 Abs. 2 Satz 2: Einwendungen gegen die Niederschrift. */
  objections: Objections;
};

export const emptyFormalities = (): Formalities => ({
  signedChair: false,
  signedMember: false,
  attendanceList: false,
  remoteParticipants: false,
  remoteConfirmations: false,
  externalParticipants: false,
  extractHandedOver: false,
  objections: "offen",
});

const FLAGS = ["signedChair", "signedMember", "attendanceList", "remoteParticipants", "remoteConfirmations", "externalParticipants", "extractHandedOver"] as const;
const OBJECTIONS: Objections[] = ["offen", "keine", "beigefuegt"];

export function normalizeFormalities(value: unknown): Formalities {
  const source = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out = emptyFormalities();
  for (const key of FLAGS) out[key] = source[key] === true;
  if (OBJECTIONS.includes(source.objections as Objections)) out.objections = source.objections as Objections;
  return out;
}

export function validFormalities(value: unknown) {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return FLAGS.every((k) => typeof v[k] === "boolean") && OBJECTIONS.includes(v.objections as Objections);
}

export type FormalityCheck = { key: string; label: string; hint: string; done: boolean };

/** Offene und erledigte Punkte; Punkte, die nicht zutreffen, entfallen. */
export function formalityChecks(f: Formalities): FormalityCheck[] {
  const checks: FormalityCheck[] = [
    { key: "signedChair", label: "Unterschrift Vorsitz", hint: f.signedChair ? "Unterschrieben" : "§ 34 Abs. 1 Satz 2 – noch offen", done: f.signedChair },
    { key: "signedMember", label: "Unterschrift weiteres Mitglied", hint: f.signedMember ? "Unterschrieben" : "§ 34 Abs. 1 Satz 2 – noch offen", done: f.signedMember },
    { key: "attendanceList", label: "Anwesenheitsliste beigefügt", hint: f.attendanceList ? "Beigefügt" : "§ 34 Abs. 1 Satz 3 – eigenhändig eingetragen", done: f.attendanceList },
  ];
  if (f.remoteParticipants)
    checks.push({ key: "remoteConfirmations", label: "Bestätigungen Video/Telefon", hint: f.remoteConfirmations ? "In Textform beigefügt" : "§ 34 Abs. 1 Satz 4 – Textform beifügen", done: f.remoteConfirmations });
  if (f.externalParticipants)
    checks.push({ key: "extractHandedOver", label: "Abschrift Arbeitgeber/Gewerkschaft", hint: f.extractHandedOver ? "Ausgehändigt" : "§ 34 Abs. 2 Satz 1 – entsprechenden Teil aushändigen", done: f.extractHandedOver });
  checks.push({
    key: "objections",
    label: "Einwendungen",
    hint: f.objections === "keine" ? "Keine erhoben" : f.objections === "beigefuegt" ? "Schriftlich beigefügt" : "§ 34 Abs. 2 Satz 2 – noch offen",
    done: f.objections !== "offen",
  });
  return checks;
}
