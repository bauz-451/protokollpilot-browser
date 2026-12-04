/** Agent-Verlauf: jede Frage mit Antwort als eigener verschlüsselter Block im Tresor ("agent:chat:<id>"). */
import { deleteBlobs, getDecrypted, listBlobs, putEncrypted } from "../local/vault";

const PREFIX = "agent:chat:";
const enc = new TextEncoder();
const dec = new TextDecoder();

export type ChatSource = { docTitle: string; section: string; text: string };

export type ChatEntry = {
  id: string;
  at: string;
  question: string;
  /** antwort: Modellantwort mit Belegen; fundstellen: ohne Modell nur Fundstellen; luecke: keine Antwort im Wissensbestand. */
  kind: "antwort" | "fundstellen" | "luecke";
  text: string;
  sources: ChatSource[];
  unbelegt?: number;
  /** Fristfrage: Der Agent zitiert Fristen nur und berechnet sie nicht. */
  frist?: boolean;
  /** Daten in der Antwort, die in keiner Quelle stehen. */
  datumUnbelegt?: string[];
  model?: string;
  /** Vom Nutzer freigegebene Internetsuche (Suchbegriff), Regel 4. */
  internet?: { query: string; at: string };
};

export async function listChats(): Promise<ChatEntry[]> {
  const out: ChatEntry[] = [];
  for (const name of await listBlobs(PREFIX)) {
    const data = await getDecrypted(name);
    if (data) out.push(JSON.parse(dec.decode(data)));
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export async function saveChat(entry: ChatEntry) {
  await putEncrypted(PREFIX + entry.id, enc.encode(JSON.stringify(entry)));
}

export async function deleteAllChats() {
  await deleteBlobs(await listBlobs(PREFIX));
}
