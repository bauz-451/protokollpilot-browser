/**
 * Verschlüsselung für den lokalen Tresor.
 *
 * Alle Inhalte werden mit AES-256-GCM verschlüsselt. Der Schlüssel wird aus
 * der Passphrase mit PBKDF2-SHA-256 abgeleitet und ist nicht exportierbar;
 * er existiert nur im Arbeitsspeicher des geöffneten Tabs.
 */
export const PBKDF2_ITERATIONS = 600_000;
const enc = new TextEncoder();

export function randomBytes(length: number) {
  return crypto.getRandomValues(new Uint8Array(length));
}

export async function deriveKey(passphrase: string, salt: Uint8Array, iterations = PBKDF2_ITERATIONS) {
  const material = await crypto.subtle.importKey("raw", enc.encode(passphrase.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Ergebnis: 12 Byte IV, danach Chiffrat mit Authentifizierungs-Tag. */
export async function encryptBytes(key: CryptoKey, plain: Uint8Array, context: string) {
  const iv = randomBytes(12);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(context) }, key, plain as BufferSource));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv);
  out.set(cipher, iv.length);
  return out;
}

export async function decryptBytes(key: CryptoKey, data: Uint8Array, context: string) {
  const iv = data.subarray(0, 12);
  const cipher = data.subarray(12);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(context) }, key, cipher as BufferSource));
}

export function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
