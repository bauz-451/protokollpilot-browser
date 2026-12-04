/**
 * Ablage für Sitzungsanlagen mit der Schnittstelle von Cloudflare R2.
 * Jede Anlage wird mitsamt Metadaten verschlüsselt in IndexedDB gespeichert.
 */
import { deleteBlobs, getDecrypted, listBlobs, putEncrypted } from "./vault";

const PREFIX = "object:";
type Metadata = { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> };
const enc = new TextEncoder();
const dec = new TextDecoder();

function pack(meta: Metadata, bytes: Uint8Array) {
  const head = enc.encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + head.length + bytes.length);
  new DataView(out.buffer).setUint32(0, head.length);
  out.set(head, 4);
  out.set(bytes, 4 + head.length);
  return out;
}

function unpack(data: Uint8Array) {
  const length = new DataView(data.buffer, data.byteOffset).getUint32(0);
  const meta = JSON.parse(dec.decode(data.subarray(4, 4 + length))) as Metadata;
  return { meta, bytes: data.slice(4 + length) };
}

export const localObjects = {
  async put(key: string, value: ArrayBuffer | Uint8Array, options: Metadata = {}) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    await putEncrypted(PREFIX + key, pack({ httpMetadata: options.httpMetadata, customMetadata: options.customMetadata }, bytes));
  },
  async get(key: string) {
    const data = await getDecrypted(PREFIX + key);
    if (!data) return null;
    const { meta, bytes } = unpack(data);
    return { key, size: bytes.byteLength, body: new Blob([bytes as BlobPart]), ...meta };
  },
  async head(key: string) {
    const keys = await listBlobs(PREFIX + key);
    return keys.includes(PREFIX + key) ? { key } : null;
  },
  async list({ prefix }: { prefix: string; cursor?: string }) {
    const keys = await listBlobs(PREFIX + prefix);
    return { objects: keys.map((k) => ({ key: k.slice(PREFIX.length) })), truncated: false as const, cursor: undefined };
  },
  async delete(keys: string | string[]) {
    await deleteBlobs((Array.isArray(keys) ? keys : [keys]).map((k) => PREFIX + k));
  },
};
