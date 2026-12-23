// Remote control: the owner emails instructions to their agent. A message counts as an instruction
// only when all three hold: it comes from an allowed address, it passes DMARC with that domain's own
// DKIM signature (sender.ts), and it went to the inbox's command address, name+do-<secret>@. The
// secret means a signed message its owner once sent to someone else can't be replayed to the agent.
//
// The setting is changed only with a wallet signature, never with an API token: the agent holds the
// token, and an agent that was fooled must not be able to add its attacker. An agent often holds the
// paying wallet too, so the owner can name another wallet, the controller, for all later changes.
import { getAddress, isAddress } from "viem";
import { deliveryAddress } from "./address.js";
import { AuthError, checkSigned, readSigned, sha256 } from "./auth.js";
import { now, type Env } from "./config.js";

export const MAX_SENDERS = 10;
const SENDER = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}[a-z]{2,24}$/;

const json = (status: number, data: unknown) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const fail = (status: number, error: string) => json(status, { error });

export interface Remote { inbox: string; senders: string[]; tag_hash: string; controller: string; updated_at: number }

export async function getRemote(env: Env, inbox: string): Promise<Remote | null> {
  const row = await env.DB.prepare("SELECT * FROM remotes WHERE inbox = ?").bind(inbox).first<Omit<Remote, "senders"> & { senders: string }>();
  return row && { ...row, senders: JSON.parse(row.senders) as string[] };
}
export const dropRemote = (env: Env, inbox: string) => env.DB.prepare("DELETE FROM remotes WHERE inbox = ?").bind(inbox).run();

/** The secret part of name+do-<secret>@…, or null for any other address. */
export const commandTag = (to: string) => /\+do-([a-z2-7]{12})@/i.exec(to)?.[1]?.toLowerCase() ?? null;
const hashTag = (inbox: string, tag: string) => sha256(`${inbox}+${tag}`);
export const tagMatches = async (r: Remote, tag: string) => (await hashTag(r.inbox, tag)) === r.tag_hash;
export const commandHashes = (inbox: string, signatures: string[]) => Promise.all([...new Set(signatures)].map((s) => sha256(`${inbox} ${s}`)));

/** 60 random bits. */
const newTag = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => "abcdefghijklmnopqrstuvwxyz234567"[b & 31]).join("");

interface Setting { inbox: string; senders: string[]; controller: string | null; newAddress: boolean }

export const remoteMessage = (s: Setting, wallet: string, time: number) => [
  `messagebox.live: set who can email instructions to the agent of ${s.inbox}`,
  `allowed senders: ${s.senders.join(", ") || "none"}`,
  `controller: ${s.controller ?? "unchanged"}`,
  `new command address: ${s.newAddress ? "yes" : "no"}`,
  `wallet: ${getAddress(wallet)}`,
  `time: ${time}`,
].join("\n");

/** Throws AuthError (a 401 with the text) on a bad value. */
function readSetting(b: { inbox?: unknown; senders?: unknown; controller?: unknown; new_address?: unknown }): Setting {
  const to = typeof b.inbox === "string" ? deliveryAddress(b.inbox.trim()) : null;
  if (!to || to.reserved) throw new AuthError("inbox: the inbox address, like johnny@messagebox.live.");
  if (to.local.length > 48) throw new AuthError("This address is too long for a command address (48 characters before the @ at most).");
  if (!Array.isArray(b.senders)) throw new AuthError("senders: a list of email addresses; empty to turn remote control off.");
  const senders = [...new Set(b.senders.map((s) => String(s).trim().toLowerCase()))].sort();
  if (senders.length > MAX_SENDERS) throw new AuthError(`senders: at most ${MAX_SENDERS}.`);
  const bad = senders.find((s) => !SENDER.test(s));
  if (bad !== undefined) throw new AuthError(`senders: "${bad.slice(0, 80)}" is not an email address. Whole domains can't be allowed.`);
  const given = b.controller !== undefined && b.controller !== null && b.controller !== "";
  if (given && (typeof b.controller !== "string" || !isAddress(b.controller, { strict: false }))) throw new AuthError("controller: a 0x address.");
  return { inbox: to.address, senders, controller: given ? getAddress(b.controller as string) : null, newAddress: b.new_address === true };
}

/** GET /api/remote/message: the exact text to sign. */
export function remoteMessageFor(url: URL): Response {
  const q = (k: string) => url.searchParams.get(k) ?? "";
  if (!isAddress(q("wallet"), { strict: false })) return fail(400, "wallet: the 0x address that signs.");
  if (!q("senders")) return fail(400, "senders: comma-separated email addresses, or none to turn remote control off.");
  let s: Setting;
  try {
    s = readSetting({ inbox: q("inbox"), senders: q("senders") === "none" ? [] : q("senders").split(","), controller: q("controller"), new_address: q("new_address") === "true" });
  } catch (e) {
    if (e instanceof AuthError) return fail(400, e.message);
    throw e;
  }
  const time = now(), wallet = getAddress(q("wallet"));
  return json(200, { inbox: s.inbox, senders: s.senders, controller: s.controller, new_address: s.newAddress, wallet, time, message: remoteMessage(s, wallet, time), then: "POST /api/remote {inbox, senders, controller, new_address, wallet, time, signature}" });
}

/** POST /api/remote. */
export async function setRemote(env: Env, b: Record<string, unknown>): Promise<Response> {
  let s: Setting;
  try {
    s = readSetting(b);
  } catch (e) {
    if (e instanceof AuthError) return fail(400, e.message);
    throw e;
  }
  const signed = readSigned(b);
  await checkSigned(env, signed, remoteMessage(s, signed.wallet, signed.time));
  const wallet = signed.wallet.toLowerCase();
  const [box, old] = await Promise.all([
    env.DB.prepare("SELECT owner FROM inboxes WHERE address = ? AND status = 'active'").bind(s.inbox).first<{ owner: string }>(),
    getRemote(env, s.inbox),
  ]);
  if (!box) return fail(404, "No such inbox, or it is closed.");
  if (wallet !== (old?.controller ?? box.owner)) {
    return fail(403, old ? "Only the controller wallet can change this inbox's remote control. Sign with it." : "Sign with the wallet that owns this inbox.");
  }
  const tag = !old || s.newAddress ? newTag() : null;
  const controller = s.controller?.toLowerCase() ?? old?.controller ?? wallet;
  await env.DB.batch([
    // Only if nobody changed the controller since it was read.
    env.DB.prepare(
      `INSERT INTO remotes (inbox, senders, tag_hash, controller, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (inbox) DO UPDATE SET senders = ?2, tag_hash = ?3, controller = ?4, updated_at = ?5 WHERE remotes.controller = ?6`,
    ).bind(s.inbox, JSON.stringify(s.senders), tag ? await hashTag(s.inbox, tag) : old!.tag_hash, controller, now(), wallet),
    // Instructions still waiting from someone who is no longer allowed stop being instructions.
    env.DB.prepare(`UPDATE messages SET trust = 'untrusted' WHERE inbox = ? AND trust = 'owner' AND lower(from_addr) NOT IN (${s.senders.map(() => "?").join(",") || "''"})`).bind(s.inbox, ...s.senders),
  ]);
  const [local, domain] = s.inbox.split("@");
  return json(200, {
    ...(await remoteStatus(env, s.inbox)),
    ...(tag
      ? { command_address: `${local}+do-${tag}@${domain}`, command_address_note: "Shown only once. Keep it private and save it as a contact: mail to it from an allowed sender is an instruction to the agent. Don't add others in copy." }
      : { command_address_note: "The command address did not change. Lost it? Set new_address to true for a new one." }),
  });
}

/** For the agent too, so it never includes the command address. */
export async function remoteStatus(env: Env, inbox: string) {
  const r = await getRemote(env, inbox);
  return { inbox, enabled: !!r?.senders.length, senders: r?.senders ?? [], controller: r ? getAddress(r.controller) : null };
}
