export const UNDO_SECONDS = 10;

export type RemovableTop = {
  number: string;
  title: string;
  hasNotes: boolean;
  hasDecision: boolean;
  hasVote: boolean;
  attachments: number;
};

/** Text der Rückfrage vor dem Entfernen eines TOPs. */
export function removeTopQuestion(top: RemovableTop): string {
  const name = `TOP ${top.number}${top.title.trim() ? ` – ${top.title.trim()}` : ""}`;
  const parts: string[] = [];
  if (top.hasNotes) parts.push("Notizen und Wortbeiträge");
  if (top.hasDecision) parts.push("der Beschlusswortlaut");
  if (top.hasVote) parts.push("die Abstimmung");
  if (top.attachments > 0) parts.push(top.attachments === 1 ? "1 Anlage" : `${top.attachments} Anlagen`);
  const content = parts.length
    ? ` Dabei werden auch ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} und ${parts[parts.length - 1]}`} entfernt.`
    : "";
  return `${name} entfernen?${content}\n\nDu kannst das ${UNDO_SECONDS} Sekunden lang rückgängig machen.`;
}
