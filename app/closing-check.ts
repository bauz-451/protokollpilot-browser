export type ClosingTop = {
  number: string;
  title: string;
  hasNotes: boolean;
  decision: string;
  hasVote: boolean;
};

export type ClosingInput = {
  quorumState: "gegeben" | "fehlt" | "offen" | string;
  invitationSentOnTime: boolean;
  chair: string;
  recorder: string;
  tops: ClosingTop[];
};

const topName = (top: ClosingTop) =>
  `TOP ${top.number}${top.title.trim() ? ` – ${top.title.trim()}` : ""}`;

/** Offene Punkte, die vor dem Abschluss einer Sitzung angezeigt werden. */
export function closingIssues(input: ClosingInput): string[] {
  const issues: string[] = [];
  if (input.quorumState === "fehlt") issues.push("Die Beschlussfähigkeit nach § 33 Abs. 2 BetrVG ist nicht gegeben.");
  else if (input.quorumState !== "gegeben") issues.push("Die Beschlussfähigkeit ist nicht geprüft (Mitgliederzahl fehlt).");
  if (!input.invitationSentOnTime) issues.push("Die rechtzeitige Einladung mit Tagesordnung ist nicht bestätigt.");
  if (!input.chair.trim()) issues.push("Vorsitz ist nicht eingetragen.");
  if (!input.recorder.trim()) issues.push("Protokollführung ist nicht eingetragen.");
  for (const top of input.tops) {
    const hasDecision = Boolean(top.decision.trim());
    if (!top.hasNotes && !hasDecision && !top.hasVote) issues.push(`${topName(top)}: noch keine Notizen.`);
    if (hasDecision && !top.hasVote) issues.push(`${topName(top)}: Beschlusswortlaut ohne Abstimmung.`);
    if (!hasDecision && top.hasVote) issues.push(`${topName(top)}: Abstimmung ohne Beschlusswortlaut.`);
  }
  return issues;
}

export function isValidTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
