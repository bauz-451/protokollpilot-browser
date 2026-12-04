/**
 * V6: Kennzeichnung vertraulicher TOPs nach § 79 BetrVG.
 * Die Markierung ist ein Hinweis für die Weitergabe. Ob eine Angabe ein Betriebs- oder
 * Geschäftsgeheimnis ist, legt der Arbeitgeber durch ausdrückliche Erklärung fest.
 */
export type ConfidentialItem = { number: string; title: string; confidential?: boolean };

export const CONFIDENTIAL_LABEL = "Vertraulich – Geheimhaltungspflicht nach § 79 BetrVG";

export function confidentialItems<T extends ConfidentialItem>(items: T[]): T[] {
  return items.filter((item) => item.confidential === true);
}

/** Text der Rückfrage vor Druck, PDF, Word-Export oder Auszug; leer, wenn nichts vertraulich ist. */
export function confidentialWarning(items: ConfidentialItem[], purpose: string): string {
  const marked = confidentialItems(items);
  if (!marked.length) return "";
  const list = marked.map((item) => `• TOP ${item.number} – ${item.title.trim() || "ohne Titel"}`).join("\n");
  return `${purpose} enthält ${marked.length === 1 ? "einen TOP, der" : `${marked.length} TOPs, die`} als vertraulich nach § 79 BetrVG markiert ${marked.length === 1 ? "ist" : "sind"}:\n${list}\n\nBetriebs- und Geschäftsgeheimnisse, die der Arbeitgeber ausdrücklich als geheimhaltungsbedürftig bezeichnet hat, dürfen nicht offenbart oder verwertet werden. Gib das Dokument nur an Berechtigte weiter.\n\nTrotzdem fortfahren?`;
}
