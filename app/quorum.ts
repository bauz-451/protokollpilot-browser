/**
 * Beschlussfähigkeit nach § 33 Abs. 2 BetrVG: Der Betriebsrat ist beschlussfähig, wenn mindestens
 * die Hälfte der Betriebsratsmitglieder an der Beschlussfassung teilnimmt; Ersatzmitglieder vertreten.
 * Video- und Telefonteilnehmer gelten als anwesend (§ 33 Abs. 1 Satz 2).
 */
export type QuorumState = "offen" | "gegeben" | "fehlt";

export type Quorum = {
  state: QuorumState;
  /** Mindestens nötige Teilnehmende. */
  needed: number;
  /** Teilnehmende, die für die Beschlussfähigkeit zählen (höchstens so viele wie Sitze). */
  counted: number;
  /** Mehr Ersatzmitglieder als fehlende Mitglieder: Eingabe prüfen. */
  tooManySubstitutes: boolean;
  text: string;
};

export const quorumNeeded = (fixedMembers: number) => Math.ceil(Math.max(0, fixedMembers) / 2);

function describe(state: QuorumState, counted: number, needed: number, what: string) {
  if (state === "offen") return "Beschlussfähigkeit offen – Zahl der Betriebsratsmitglieder fehlt";
  return state === "gegeben"
    ? `Beschlussfähig: ${counted} ${what}, mindestens ${needed} nötig`
    : `Nicht beschlussfähig: ${counted} ${what}, mindestens ${needed} nötig`;
}

/** Beschlussfähigkeit aus der Anwesenheit der Sitzung. */
export function sessionQuorum(fixedMembers: number, absentFixed: number, substituteMembers: number): Quorum {
  const fixed = Math.max(0, fixedMembers);
  const absent = Math.min(fixed, Math.max(0, absentFixed));
  const substitutes = Math.max(0, substituteMembers);
  const needed = quorumNeeded(fixed);
  const counted = fixed - absent + Math.min(substitutes, absent);
  const state: QuorumState = fixed === 0 ? "offen" : counted >= needed ? "gegeben" : "fehlt";
  return { state, needed, counted, tooManySubstitutes: substitutes > absent, text: describe(state, counted, needed, "anwesend") };
}

/** Beschlussfähigkeit einer einzelnen Abstimmung: Ja, Nein und Enthaltung nehmen an der Beschlussfassung teil. */
export function voteQuorum(fixedMembers: number, vote: { yes: number; no: number; abstain: number }): Quorum {
  const fixed = Math.max(0, fixedMembers);
  const needed = quorumNeeded(fixed);
  const counted = Math.max(0, vote.yes) + Math.max(0, vote.no) + Math.max(0, vote.abstain);
  const state: QuorumState = fixed === 0 ? "offen" : counted >= needed ? "gegeben" : "fehlt";
  return { state, needed, counted, tooManySubstitutes: false, text: describe(state, counted, needed, "stimmen ab") };
}
