// Incoming mail, from Cloudflare Email Routing's catch-all on both domains. Mail for an address
// that isn't live, or past an inbox's limits, is refused at the door: nothing is stored.
import PostalMime, { type Email } from "postal-mime";
import { deliveryAddress } from "./address.js";
import { GRACE_S, LIMITS, now, type Env } from "./config.js";
import { commandHashes, commandTag, getRemote, tagMatches } from "./remote.js";
import { defang, scanMessage, type Scan } from "./scan.js";
import { checkCommand, fromAddress, isVerified, readHeaders, readVerdict, type Header } from "./sender.js";

/** The part of ForwardableEmailMessage this uses, so tests can make one. */
export interface IncomingMail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

const ADMIN = new Set(["postmaster", "abuse", "contact"]);
const NOT_FOUND = "5.1.1 No such mailbox here";

/**
 * A message id is "1", its number in the inbox (8 digits), then 12 random hex characters. The number is given by
 * the statement that saves the message, so ids sort in the order messages became readable: paging with `after`
 * never skips one. Ids from before 2026-12-23 are "0" and a time in base36, so they sort first.
 */
const randomPart = () => [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Where a message's content is. It is stored before its number is known, so newer ones go by the random part. */
export const mailKey = (address: string, id: string) => `m/${address}/${id.startsWith("1") ? id.slice(9) : id}`;

/** Is mail for this inbox accepted now? Paid inboxes keep receiving through the plan's grace period. */
async function deliverable(env: Env, address: string): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT i.kind, p.expires_at FROM inboxes i LEFT JOIN plans p ON p.id = i.plan_id
     WHERE i.address = ? AND i.status = 'active'`,
  ).bind(address).first<{ kind: string; expires_at: number | null }>();
  if (!row) return false;
  if (row.kind === "asi") return true;
  return row.expires_at !== null && row.expires_at + GRACE_S > now();
}

export interface Inspected { headers: Header[]; email: Email; verified: boolean; scan: Scan }
const UNREADABLE: Scan = { risk: "suspicious", reasons: [{ code: "unreadable", detail: "Could not be read as a normal email, so it was not screened." }], text: "" };

/** Parses and screens a stored message. Never throws: what can't be screened is suspicious. */
export async function inspect(raw: ArrayBuffer): Promise<Inspected> {
  const headers = readHeaders(new Uint8Array(raw));
  const verdict = readVerdict(headers);
  let verified = isVerified(headers, verdict);
  let email: Email;
  try {
    // An attached email stays an attachment: inlined, its text would pass for the sender's own.
    email = await PostalMime.parse(raw, { forceRfc822Attachments: true });
    // The address that was verified must be the one that is shown and stored.
    verified &&= email.from?.address?.toLowerCase() === fromAddress(headers);
  } catch {
    return { headers, email: { headers: [], headerLines: [], attachments: [] } as unknown as Email, verified, scan: UNREADABLE };
  }
  try {
    const scan = scanMessage({
      subject: email.subject, fromName: email.from?.name, from: email.from?.address,
      replyTo: email.replyTo?.flatMap((a) => (a.address ? [a.address] : [])),
      text: email.text, html: email.html, attachments: email.attachments,
      verified: verified ? true : verdict?.dmarc === "fail" ? false : null,
    });
    return { headers, email, verified, scan };
  } catch (e) {
    console.error("scan", String(e));
    return { headers, email, verified, scan: { ...UNREADABLE, text: email.text ?? "" } };
  }
}

/** Is this an instruction from the inbox's owner? Null when it wasn't sent to the command address. */
async function asCommand(env: Env, to: string, address: string, headers: Header[], subject: string | undefined) {
  const tag = commandTag(to);
  if (!tag) return null;
  const remote = await getRemote(env, address);
  if (!remote?.senders.length || !(await tagMatches(remote, tag))) return null;
  const refuse = (reason: string) => ({ ok: false as const, reason: { code: "command_refused", detail: `Sent to the command address, but not accepted as an instruction: ${reason}.` } });
  const c = checkCommand(headers, remote.senders, now());
  if (!c.ok) return refuse(c.reason);
  if (/^\s*(?:fwd?|wg|rv|tr)\s*:/i.test(subject ?? "")) return refuse("it is a forwarded message");
  const hashes = await commandHashes(address, c.signatures);
  for (const h of hashes) if (await env.DB.prepare("SELECT 1 FROM commands WHERE hash = ?").bind(h).first()) return refuse("the same message was already used");
  return { ok: true as const, hashes };
}

export async function receive(mail: IncomingMail, env: Env): Promise<void> {
  const to = deliveryAddress(mail.to);
  if (!to) return mail.setReject(NOT_FOUND);
  if (to.reserved) {
    if (ADMIN.has(to.local) && env.ADMIN_EMAIL) {
      await mail.forward(env.ADMIN_EMAIL);
      return;
    }
    return mail.setReject(NOT_FOUND);
  }
  if (!(await deliverable(env, to.address))) return mail.setReject(NOT_FOUND);
  const size = mail.rawSize;
  if (size > LIMITS.messageBytes) return mail.setReject(`5.3.4 Message larger than ${LIMITS.messageBytes / 1024 / 1024} MB`);

  // Take the room first, in one statement, so two messages at once can't both squeeze past a limit.
  const day = new Date().toISOString().slice(0, 10);
  const took = await env.DB.prepare(
    `UPDATE inboxes SET bytes = bytes + ?1,
       day_count = CASE WHEN day = ?2 THEN day_count + 1 ELSE 1 END, day = ?2
     WHERE address = ?3 AND bytes + ?1 <= ?4 AND (day IS NOT ?2 OR day_count < ?5)`,
  ).bind(size, day, to.address, LIMITS.storageBytes, LIMITS.messagesPerDay).run();
  if (!took.meta.changes) {
    const row = await env.DB.prepare("SELECT bytes FROM inboxes WHERE address = ?").bind(to.address).first<{ bytes: number }>();
    return mail.setReject(row && row.bytes + size > LIMITS.storageBytes ? "5.2.2 Mailbox full" : "4.2.1 Too much mail for this mailbox today, try tomorrow");
  }

  const release = () => env.DB.prepare("UPDATE inboxes SET bytes = MAX(0, bytes - ?), day_count = MAX(0, day_count - 1) WHERE address = ?").bind(size, to.address).run();
  try {
    const raw = await new Response(mail.raw).arrayBuffer();
    const { headers, email, verified, scan } = await inspect(raw);
    const command = await asCommand(env, mail.to, to.address, headers, email.subject);
    if (command && !command.ok) {
      scan.reasons.unshift(command.reason);
      if (scan.risk === "low") scan.risk = "suspicious";
    }
    const random = randomPart();
    await env.MAIL.put(`m/${to.address}/${random}`, raw, { httpMetadata: { contentType: "message/rfc822" } });
    const text = (scan.risk === "low" ? scan.text : defang(scan.text)).replace(/\s+/g, " ").trim();
    await env.DB.batch([ // one transaction
      env.DB.prepare("UPDATE inboxes SET seq = seq + 1 WHERE address = ?").bind(to.address),
      env.DB.prepare(
        "INSERT INTO messages (id, inbox, from_addr, from_name, subject, snippet, attachments, bytes, received_at, risk, reasons, trust, sender_verified) SELECT '1' || printf('%08d', seq) || ?, address, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM inboxes WHERE address = ?",
      ).bind(
        random,
        (email.from?.address ?? mail.from).slice(0, 320),
        email.from?.name?.slice(0, 200) || null,
        email.subject?.slice(0, 500) ?? null,
        text.slice(0, 200) || null,
        email.attachments?.length ?? 0,
        size, now(), scan.risk, JSON.stringify(scan.reasons), command?.ok ? "owner" : "untrusted", verified ? 1 : 0, to.address,
      ),
      // With the message, so a retry after a failure isn't taken for a repeat.
      ...(command?.ok ? command.hashes.map((h) => env.DB.prepare("INSERT INTO commands (hash, used_at) VALUES (?, ?)").bind(h, now())) : []),
    ]);
  } catch (e) {
    await release().catch(() => {});
    throw e; // a temporary failure: the sending server tries again later
  }
}
