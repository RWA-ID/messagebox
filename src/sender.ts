// Who really sent a message. Cloudflare checks SPF, DKIM and DMARC and writes the result at the very
// top of the message. Everything below that was written by the sender, who can write a fake result
// too, so only Cloudflare's own block counts, and anything ambiguous counts as "not verified".

export type Header = readonly [name: string, value: string];

/** The header lines of a raw message, unfolded, in order. */
export function readHeaders(raw: Uint8Array): Header[] {
  const head = new TextDecoder("latin1").decode(raw.subarray(0, 256 * 1024));
  const end = /\r?\n\r?\n/.exec(head);
  const out: [string, string][] = [];
  for (const line of (end ? head.slice(0, end.index) : head).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1]![1] += ` ${line.trim()}`;
    else {
      const colon = line.indexOf(":");
      if (colon > 0) out.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
    }
  }
  return out;
}

export const headerValues = (headers: Header[], name: string) => headers.filter(([n]) => n === name).map(([, v]) => v);

export interface Verdict {
  dmarc: string;
  dmarcDomain: string;
  /** Signatures that passed, as Cloudflare names them: domain and the start of the b= value. */
  dkim: { domain: string; b: string }[];
}

/** Cloudflare's verdict, or null when there is none to rely on. */
export function readVerdict(headers: Header[]): Verdict | null {
  if (headers[0]?.[0] !== "received" || !/\bby cloudflare-email\.net \(cloudflare\)/i.test(headers[0][1])) return null;
  const next = headers.findIndex(([n], i) => i > 0 && n === "received");
  const own = headerValues(headers.slice(0, next < 0 ? headers.length : next), "authentication-results");
  if (own.length !== 1 || !/^mx\.cloudflare\.net\s*;/i.test(own[0]!)) return null;
  // The sender picks the envelope address, which is quoted further on (in the spf part) and could
  // imitate a result. So: exactly one dmarc= (policy.dmarc= is part of it), and only signatures listed before it.
  if ((own[0]!.match(/(?<![\w.])dmarc\s*=/gi) ?? []).length !== 1) return null;
  const parts = own[0]!.split(";").map((p) => p.trim());
  const at = parts.findIndex((p) => /^dmarc\s*=/i.test(p));
  if (at < 0) return null;
  const dmarc = /^dmarc=(\w+)/i.exec(parts[at]!)?.[1]?.toLowerCase() ?? "none";
  const dmarcDomain = /\bheader\.from=([\w.-]+)/i.exec(parts[at]!)?.[1]?.toLowerCase() ?? "";
  const dkim = parts.slice(1, at).flatMap((p) => {
    const domain = /\bheader\.d=([\w.-]+)/i.exec(p)?.[1]?.toLowerCase();
    const b = /\bheader\.b="?([A-Za-z0-9+/=]+)/i.exec(p)?.[1];
    return /^dkim=pass\b/i.test(p) && domain && b ? [{ domain, b }] : [];
  });
  return { dmarc, dmarcDomain, dkim };
}

export const under = (domain: string, parent: string) => domain === parent || domain.endsWith(`.${parent}`);

/** The one address in a From header, lowercase; null when it is missing, doubled or odd. */
export function fromAddress(headers: Header[]): string | null {
  const from = headerValues(headers, "from");
  if (from.length !== 1) return null;
  const m = /^(?:"[^"\\]*"|[^<>@",]*)\s*<([^<>\s@",]+@[a-z0-9.-]+)>$|^([^<>\s@",]+@[a-z0-9.-]+)$/i.exec(from[0]!.trim());
  return (m?.[1] ?? m?.[2])?.toLowerCase() ?? null;
}

/** True when the From address is proven to be the sender's own (DMARC pass). */
export function isVerified(headers: Header[], verdict = readVerdict(headers)): boolean {
  const from = fromAddress(headers);
  return !!from && !!verdict?.dmarcDomain && verdict.dmarc === "pass" && under(from.split("@")[1]!, verdict.dmarcDomain);
}

const tag = (signature: string, name: string) =>
  signature.split(";").map((t) => t.trim()).find((t) => new RegExp(`^${name}\\s*=`, "i").test(t))?.replace(/^[^=]*=/, "").replace(/\s+/g, "") ?? null;

/** Commands older than this are refused. */
export const COMMAND_AGE_S = 86400;

export type CommandCheck = { ok: true; from: string; signatures: string[] } | { ok: false; reason: string };

/**
 * Is this message, sent to the command address, really an instruction from one of `senders`?
 * `signatures` identify it, so that the same one can't be used twice.
 */
export function checkCommand(headers: Header[], senders: string[], now: number): CommandCheck {
  const no = (reason: string): CommandCheck => ({ ok: false, reason });
  // DKIM signs the last copy of a header while a reader may show the first.
  for (const h of ["from", "subject", "date", "message-id", "content-type", "content-transfer-encoding"]) {
    if (headerValues(headers, h).length > 1) return no(`it has more than one ${h} header`);
  }
  const from = fromAddress(headers);
  if (!from) return no("its From header is unusual");
  if (!senders.includes(from)) return no("the sender is not on the allowed list");
  const verdict = readVerdict(headers);
  if (!isVerified(headers, verdict)) return no("the sender could not be verified (DMARC did not pass)");
  const domain = from.split("@")[1]!;
  const written = headerValues(headers, "dkim-signature");
  const signatures: string[] = [];
  for (const { domain: d, b } of verdict!.dkim) {
    if (!under(domain, d)) continue;
    const sig = written.find((s) => tag(s, "d")?.toLowerCase() === d && tag(s, "b")?.startsWith(b));
    if (!sig) continue;
    const signed = (tag(sig, "h") ?? "").toLowerCase().split(":");
    if (tag(sig, "l") !== null || !["from", "subject", "date"].every((h) => signed.includes(h))) continue;
    signatures.push(`${d}:${tag(sig, "b")!.replace(/=+$/, "")}`);
  }
  if (!signatures.length) return no("it has no full DKIM signature from the sender's own domain");
  const date = Date.parse(headerValues(headers, "date")[0] ?? "") / 1000;
  if (!(date > now - COMMAND_AGE_S && date < now + 900)) return no("it is dated more than a day ago, or in the future");
  const auto = headerValues(headers, "auto-submitted")[0];
  if ((auto && !/^no\b/i.test(auto)) || headerValues(headers, "list-id").length) return no("it is an automatic or mailing-list message");
  return { ok: true, from, signatures };
}

const QUOTE_START = [
  /^\s*>/,
  /^\s*-{2,}\s*(original|forwarded) message/i,
  /^\s*begin forwarded message\s*:/i,
  /^\s*_{10,}\s*$/,
  /^\s*(on|el|le|am|em|il)\s.{5,250}(wrote|escribió|écrit|schrieb|escreveu|ha scritto)\s*:\s*$/i,
];

/** Splits what the owner typed from what they quoted or forwarded, which someone else wrote. */
export function splitQuoted(text: string): { own: string; quoted: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let cut = lines.findIndex((line, i) => {
    if (line.length > 1000) return false;
    if (QUOTE_START.some((r) => r.test(line))) return true;
    // "On <date>, <someone>" and "wrote:" are often wrapped over two lines.
    if (/^\s*(on|el|le|am|em|il)\s/i.test(line) && (lines[i + 1] ?? "").length < 300 && QUOTE_START[4]!.test(`${line.trim()} ${(lines[i + 1] ?? "").trim()}`)) return true;
    // Outlook: From: / Sent: / To: / Subject:
    return /^\s*\*?(from|de|von|da)\s*:/i.test(line) && lines.slice(i + 1, i + 5).some((l) => /^\s*\*?(sent|date|to|subject|enviado|fecha|para|asunto|gesendet|an|betreff|envoyé|objet)\s*:/i.test(l));
  });
  if (cut < 0) cut = lines.length;
  return { own: lines.slice(0, cut).join("\n").trim(), quoted: lines.slice(cut).join("\n").trim() };
}
