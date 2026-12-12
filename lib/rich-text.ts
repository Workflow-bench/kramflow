// Safe inline rich text for notes (KF-067). A tiny, closed grammar: **bold**, *italic*, [label](https://link) and bare http(s) links. Nothing is ever
// turned into HTML: the parser returns plain tokens, the renderer builds React elements, and every link passes isSafeUrl. Imported or pasted text
// therefore cannot carry a script, an event handler, a data: URL or a javascript: link. The same tokens flatten to plain text for outputs and exports.
export type Token =
  | { t: "text"; v: string }
  | { t: "bold"; v: Token[] }
  | { t: "italic"; v: Token[] }
  | { t: "link"; href: string; v: string };

const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
/** True for a URL a note may link to. Rejects other schemes (javascript:, data:, file:, vbscript:), control characters and embedded credentials. */
export function isSafeUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s || s.length > 2000 || /[\u0000-\u001f\u007f\s]/.test(s)) return false;
  try {
    const u = new URL(s);
    if (!SAFE_SCHEMES.has(u.protocol)) return false;
    if ((u.protocol === "http:" || u.protocol === "https:") && (u.username || u.password)) return false;
    return true;
  } catch {
    return false;
  }
}

const MAX_LEN = 20_000;
const MAX_DEPTH = 3;
/** Parse a note. Input beyond the bound is cut at the bound (rendered as is, never partially interpreted past it). */
export function parseRich(input: string, depth = 0): Token[] {
  const src = input.length > MAX_LEN ? input.slice(0, MAX_LEN) : input;
  const out: Token[] = [];
  let buf = "";
  const flush = () => { if (buf) { out.push({ t: "text", v: buf }); buf = ""; } };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    let m: RegExpExecArray | null;
    if ((m = /^\[([^\]\n]{1,200})\]\(([^)\s]{1,2000})\)/.exec(rest)) && isSafeUrl(m[2])) {
      flush();
      out.push({ t: "link", href: m[2], v: m[1] });
      i += m[0].length;
    } else if (depth < MAX_DEPTH && (m = /^\*\*([^*\s](?:[^\n]*?[^\s])?)\*\*/.exec(rest))) {
      flush();
      out.push({ t: "bold", v: parseRich(m[1], depth + 1) });
      i += m[0].length;
    } else if (depth < MAX_DEPTH && (m = /^\*([^*\s](?:[^*\n]*[^*\s])?)\*/.exec(rest))) {
      flush();
      out.push({ t: "italic", v: parseRich(m[1], depth + 1) });
      i += m[0].length;
    } else if ((m = /^https?:\/\/[^\s<>"')]+/.exec(rest)) && isSafeUrl(m[0].replace(/[.,;:!?]+$/, ""))) {
      const url = m[0].replace(/[.,;:!?]+$/, "");
      flush();
      out.push({ t: "link", href: url, v: url });
      i += url.length;
    } else {
      buf += src[i];
      i += 1;
    }
  }
  flush();
  return out;
}

/** Plain text for displays that cannot style, exports and search: markers removed, link targets kept in brackets so no information is lost. */
export function toPlain(tokens: Token[]): string {
  return tokens.map((k) => (k.t === "text" ? k.v : k.t === "link" ? (k.v === k.href ? k.href : `${k.v} (${k.href})`) : toPlain(k.v))).join("");
}
export const plainOf = (input: string) => toPlain(parseRich(input));
