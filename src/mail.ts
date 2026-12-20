// Incoming mail, from Cloudflare Email Routing's catch-all on both domains. Mail for an address
// that isn't live, or past an inbox's limits, is refused at the door: nothing is stored.
import PostalMime from "postal-mime";
import { deliveryAddress } from "./address.js";
import { GRACE_S, LIMITS, now, type Env } from "./config.js";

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

/** Sortable by arrival: base36 milliseconds, then randomness. */
export function messageId(): string {
  const r = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${Date.now().toString(36).padStart(9, "0")}${r}`;
}

export const mailKey = (address: string, id: string) => `m/${address}/${id}`;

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
    const parsed = await PostalMime.parse(raw).catch(() => null);
    const id = messageId();
    await env.MAIL.put(mailKey(to.address, id), raw, { httpMetadata: { contentType: "message/rfc822" } });
    const text = (parsed?.text ?? "").replace(/\s+/g, " ").trim();
    await env.DB.prepare(
      "INSERT INTO messages (id, inbox, from_addr, from_name, subject, snippet, attachments, bytes, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      id, to.address,
      (parsed?.from?.address ?? mail.from).slice(0, 320),
      parsed?.from?.name?.slice(0, 200) || null,
      parsed?.subject?.slice(0, 500) ?? null,
      text.slice(0, 200) || null,
      parsed?.attachments?.length ?? 0,
      size, now(),
    ).run();
  } catch (e) {
    await release().catch(() => {});
    throw e; // a temporary failure: the sending server tries again later
  }
}
