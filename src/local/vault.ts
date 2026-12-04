/**
 * Lokaler Tresor: hält den Schlüssel im Arbeitsspeicher und verschlüsselt
 * alles, was in IndexedDB geschrieben wird.
 */
import { BLOBS, META, idbClear, idbDelete, idbEntries, idbGet, idbKeys, idbPut } from "./idb";
import { PBKDF2_ITERATIONS, decryptBytes, deriveKey, encryptBytes, fromBase64, randomBytes, toBase64 } from "./crypto";

export const MIN_PASSPHRASE_LENGTH = 12;
const CHECK = "protokollpilot-tresor-ok";
const enc = new TextEncoder();
const dec = new TextDecoder();

type VaultMeta = { format: "protokollpilot-tresor"; version: 1; salt: string; iterations: number; check: string; createdAt: string };

let key: CryptoKey | null = null;

export function isUnlocked() { return key !== null; }

export async function vaultExists() {
  return Boolean(await idbGet<VaultMeta>(META, "vault"));
}

export async function createVault(passphrase: string) {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) throw new Error(`Die Passphrase muss mindestens ${MIN_PASSPHRASE_LENGTH} Zeichen lang sein.`);
  if (await vaultExists()) throw new Error("Es gibt bereits einen Tresor in diesem Browser.");
  const salt = randomBytes(16);
  const newKey = await deriveKey(passphrase, salt);
  const meta: VaultMeta = {
    format: "protokollpilot-tresor", version: 1, salt: toBase64(salt), iterations: PBKDF2_ITERATIONS,
    check: toBase64(await encryptBytes(newKey, enc.encode(CHECK), "check")), createdAt: new Date().toISOString(),
  };
  await idbPut(META, "vault", meta);
  key = newKey;
}

export async function unlockVault(passphrase: string) {
  const meta = await idbGet<VaultMeta>(META, "vault");
  if (!meta) throw new Error("Kein Tresor vorhanden.");
  const candidate = await deriveKey(passphrase, fromBase64(meta.salt), meta.iterations);
  try {
    const plain = dec.decode(await decryptBytes(candidate, fromBase64(meta.check), "check"));
    if (plain !== CHECK) throw new Error();
  } catch {
    throw new Error("Passphrase falsch. Die Daten bleiben verschlüsselt.");
  }
  key = candidate;
}

export function lockVault() { key = null; }

function requireKey() {
  if (!key) throw new VaultLockedError();
  return key;
}

export class VaultLockedError extends Error {
  constructor() { super("Der Tresor ist gesperrt."); }
}

export async function putEncrypted(name: string, plain: Uint8Array) {
  await idbPut(BLOBS, name, await encryptBytes(requireKey(), plain, name));
}

export async function getDecrypted(name: string): Promise<Uint8Array | null> {
  const stored = await idbGet<Uint8Array>(BLOBS, name);
  if (!stored) return null;
  return decryptBytes(requireKey(), stored, name);
}

export async function deleteBlobs(names: string[]) { if (names.length) await idbDelete(BLOBS, names); }
export async function listBlobs(prefix: string) { return idbKeys(BLOBS, prefix); }

/** Komplettsicherung: Metadaten und bereits verschlüsselte Blöcke, nie Klartext. */
export async function exportVault() {
  requireKey();
  const meta = await idbGet<VaultMeta>(META, "vault");
  const blobs = (await idbEntries(BLOBS)).map(([name, value]) => [name, toBase64(value as Uint8Array)]);
  return JSON.stringify({ format: "protokollpilot-sicherung", version: 1, createdAt: new Date().toISOString(), vault: meta, blobs });
}

/** Prüft die Passphrase gegen die Sicherung und ersetzt danach den lokalen Tresor. */
export async function importVault(text: string, passphrase: string) {
  let data: any;
  try { data = JSON.parse(text); } catch { throw new Error("Die Datei ist keine gültige Sicherung."); }
  if (data?.format !== "protokollpilot-sicherung" || data.version !== 1 || data.vault?.format !== "protokollpilot-tresor" || !Array.isArray(data.blobs)) throw new Error("Die Datei ist keine gültige ProtokollPilot-Sicherung.");
  const candidate = await deriveKey(passphrase, fromBase64(data.vault.salt), data.vault.iterations);
  try {
    if (dec.decode(await decryptBytes(candidate, fromBase64(data.vault.check), "check")) !== CHECK) throw new Error();
  } catch {
    throw new Error("Passphrase passt nicht zu dieser Sicherung.");
  }
  for (const [name, value] of data.blobs) await decryptBytes(candidate, fromBase64(value), name);
  await idbClear();
  await idbPut(META, "vault", data.vault);
  for (const [name, value] of data.blobs) await idbPut(BLOBS, name, fromBase64(value));
  key = candidate;
}

/**
 * Einzelne Datei (z. B. Ordnersicherung) mit dem Tresorschlüssel verschlüsseln.
 * Salz, Iterationen und Prüfwert stehen mit in der Datei, damit sie auch in
 * einem anderen Browser mit derselben Passphrase geöffnet werden kann.
 */
export async function encryptFileContent(plain: string, context: string) {
  const meta = await idbGet<VaultMeta>(META, "vault");
  if (!meta) throw new Error("Kein Tresor vorhanden.");
  const data = await encryptBytes(requireKey(), enc.encode(plain), context);
  return { vault: { salt: meta.salt, iterations: meta.iterations, check: meta.check }, data: toBase64(data) };
}

/** Entschlüsselt eine solche Datei: mit dem geöffneten Tresor, wenn er passt, sonst mit der angegebenen Passphrase. */
export async function decryptFileContent(file: { vault: { salt: string; iterations: number; check: string }; data: string }, context: string, passphrase?: string) {
  const meta = await idbGet<VaultMeta>(META, "vault");
  let candidate: CryptoKey | null = key && meta && meta.salt === file.vault.salt ? key : null;
  if (!candidate) {
    if (!passphrase) throw new Error("Diese Datei stammt aus einem anderen Tresor. Bitte die Passphrase dieses Tresors eingeben.");
    candidate = await deriveKey(passphrase, fromBase64(file.vault.salt), file.vault.iterations);
    try {
      if (dec.decode(await decryptBytes(candidate, fromBase64(file.vault.check), "check")) !== CHECK) throw new Error();
    } catch {
      throw new Error("Passphrase passt nicht zu dieser Sicherungsdatei.");
    }
  }
  try {
    return dec.decode(await decryptBytes(candidate, fromBase64(file.data), context));
  } catch {
    throw new Error("Die Sicherungsdatei ist beschädigt oder gehört nicht zu ProtokollPilot.");
  }
}
