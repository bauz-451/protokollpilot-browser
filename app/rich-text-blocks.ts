/**
 * Zerlegt den Rich-Text der Notizen (nur die erlaubten Tags p, div, br, strong,
 * b, em, i, u, ul, ol, li, h4, blockquote) in Absätze mit Formatierung, damit
 * der Word-Export Fett, Kursiv, Unterstrichen, Listen und Zwischenüberschriften
 * behält. Ohne DOM, damit es im Test läuft.
 */
export type Run = { text: string; bold: boolean; italic: boolean; underline: boolean };
export type Block = { kind: "absatz" | "punkt" | "nummer" | "ueberschrift" | "zitat"; number?: number; runs: Run[] };

const decode = (text: string) =>
  text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

export function richTextBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  const style = { b: 0, i: 0, u: 0 };
  const lists: { ordered: boolean; count: number }[] = [];
  let quote = 0;
  let heading = false;
  let current: Block | null = null;
  const close = () => {
    if (current) {
      // Leerraum am Rand entfernen, leere Absätze weglassen.
      const runs = current.runs.filter((r) => r.text);
      if (runs.length) { runs[0].text = runs[0].text.replace(/^\s+/, ""); runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, ""); }
      current.runs = runs.filter((r) => r.text);
      if (current.runs.length) blocks.push(current);
    }
    current = null;
  };
  const open = (block?: Block) => {
    close();
    current = block || { kind: heading ? "ueberschrift" : quote ? "zitat" : "absatz", runs: [] };
  };
  for (const token of html.split(/(<[^>]+>)/)) {
    const tag = token.match(/^<(\/?)([a-z0-9]+)[^>]*>$/i);
    if (!tag) {
      const text = decode(token).replace(/\s+/g, " ");
      if (!text.trim() && !current) continue;
      if (!current) open();
      current!.runs.push({ text, bold: style.b > 0, italic: style.i > 0, underline: style.u > 0 });
      continue;
    }
    const closing = tag[1] === "/";
    const name = tag[2].toLowerCase();
    const delta = closing ? -1 : 1;
    if (name === "strong" || name === "b") style.b = Math.max(0, style.b + delta);
    else if (name === "em" || name === "i") style.i = Math.max(0, style.i + delta);
    else if (name === "u") style.u = Math.max(0, style.u + delta);
    else if (name === "br") open(current ? { kind: (current as Block).kind === "nummer" || (current as Block).kind === "punkt" ? "absatz" : (current as Block).kind, runs: [] } : undefined);
    else if (name === "ul" || name === "ol") { close(); if (closing) lists.pop(); else lists.push({ ordered: name === "ol", count: 0 }); }
    else if (name === "li") {
      if (closing) { close(); continue; }
      const list = lists[lists.length - 1];
      if (list?.ordered) open({ kind: "nummer", number: ++list.count, runs: [] });
      else open({ kind: "punkt", runs: [] });
    }
    else if (name === "h4") { close(); heading = !closing; }
    else if (name === "blockquote") { close(); quote = Math.max(0, quote + delta); }
    else if (name === "p" || name === "div") close();
  }
  close();
  return blocks;
}
