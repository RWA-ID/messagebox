// Remote control: the owner emails instructions to their agent. A message counts as an instruction
// only when all three hold: it comes from an allowed address, it passes DMARC with that domain's own
// DKIM signature (sender.ts), and it went to the inbox's command address, name+do-<secret>@. The
// secret means a signed message its owner once sent to someone else can't be replayed to the agent.
//
// The setting is changed only with a wallet signature, never with an API token: the agent holds the
// token, and an agent that was fooled must not be able to add its attacker. An agent often holds the
// paying wallet too, so the owner can name another wallet, the controller, for all later changes.
//
// The same setting can limit whose mail the agent reads at all (read_from). Mail from anyone else is
// kept but locked: not even ?reveal=true opens it, only the owner can, by adding the sender.
import { getAddress, isAddress } from "viem";
import { deliveryAddress } from "./address.js";
import { AuthError, checkSigned, readSigned, sha256 } from "./auth.js";
import { now, type Env } from "./config.js";
import { under } from "./sender.js";

export const MAX_SENDERS = 10;
export const MAX_READ_FROM = 100;
const SENDER = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,8}[a-z]{2,24}$/;

const json = (status: number, data: unknown) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const fail = (status: number, error: string) => json(status, { error });

export interface Remote { inbox: string; senders: string[]; tag_hash: string; controller: string; updated_at: number; /** null: everyone */ read_from: string[] | null }

export async function getRemote(env: Env, inbox: string): Promise<Remote | null> {
  const row = await env.DB.prepare("SELECT * FROM remotes WHERE inbox = ?").bind(inbox).first<Omit<Remote, "senders" | "read_from"> & { senders: string; read_from: string | null }>();
  return row && { ...row, senders: JSON.parse(row.senders) as string[], read_from: row.read_from === null ? null : (JSON.parse(row.read_from) as string[]) };
}
export const dropRemote = (env: Env, inbox: string) => env.DB.prepare("DELETE FROM remotes WHERE inbox = ?").bind(inbox).run();

/** May the agent read mail from this sender? Only a verified address can be a trusted one. */
export function mayRead(r: Remote | null, from: string, verified: boolean): boolean {
  if (!r?.read_from) return true;
  if (!verified) return false;
  const a = from.toLowerCase(), domain = a.split("@").pop()!;
  return [...r.senders, ...r.read_from].some((t) => (t[0] === "@" ? under(domain, t.slice(1)) : t === a));
}

const TAG = /(\+do-)[a-z2-7]{12}(?=@)/gi;
/** Masks command addresses, so that reading a message never tells the agent its owner's secret. */
export const maskTag = (s: string) => s.replace(TAG, "$1************");
export function maskTagIn(raw: ArrayBuffer): Uint8Array {
  const out = new Uint8Array(raw.slice(0));
  for (const m of new TextDecoder("latin1").decode(out).matchAll(TAG)) out.fill(42, m.index + 4, m.index + m[0].length);
  return out;
}

/** The secret part of name+do-<secret>@…, or null for any other address. */
export const commandTag = (to: string) => /\+do-([a-z2-7]{12})@/i.exec(to)?.[1]?.toLowerCase() ?? null;
const hashTag = (inbox: string, tag: string) => sha256(`${inbox}+${tag}`);
export const tagMatches = async (r: Remote, tag: string) => (await hashTag(r.inbox, tag)) === r.tag_hash;
export const commandHashes = (inbox: string, signatures: string[]) => Promise.all([...new Set(signatures)].map((s) => sha256(`${inbox} ${s}`)));

/** 60 random bits. */
const newTag = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => "abcdefghijklmnopqrstuvwxyz234567"[b & 31]).join("");

interface Setting { inbox: string; senders: string[]; /** undefined: unchanged, null: everyone */ readFrom: string[] | null | undefined; controller: string | null; newAddress: boolean }

export const remoteMessage = (s: Setting, wallet: string, time: number) => [
  `messagebox.live: set who can email instructions to the agent of ${s.inbox}`,
  `allowed senders: ${s.senders.join(", ") || "none"}`,
  `agent reads mail from: ${s.readFrom === undefined ? "unchanged" : s.readFrom === null ? "everyone" : `only ${["allowed senders", ...s.readFrom].join(", ")}`}`,
  `controller: ${s.controller ?? "unchanged"}`,
  `new command address: ${s.newAddress ? "yes" : "no"}`,
  `wallet: ${getAddress(wallet)}`,
  `time: ${time}`,
].join("\n");

/** Throws AuthError (a 401 with the text) on a bad value. */
function readSetting(b: { inbox?: unknown; senders?: unknown; read_from?: unknown; controller?: unknown; new_address?: unknown }): Setting {
  const to = typeof b.inbox === "string" ? deliveryAddress(b.inbox.trim()) : null;
  if (!to || to.reserved) throw new AuthError("inbox: the inbox address, like johnny@messagebox.live.");
  if (to.local.length > 48) throw new AuthError("This address is too long for a command address (48 characters before the @ at most).");
  if (!Array.isArray(b.senders)) throw new AuthError("senders: a list of email addresses; empty to turn remote control off.");
  const senders = [...new Set(b.senders.map((s) => String(s).trim().toLowerCase()))].sort();
  if (senders.length > MAX_SENDERS) throw new AuthError(`senders: at most ${MAX_SENDERS}.`);
  const bad = senders.find((s) => !SENDER.test(s));
  if (bad !== undefined) throw new AuthError(`senders: "${bad.slice(0, 80)}" is not an email address. Whole domains can't be allowed.`);
  let readFrom: Setting["readFrom"];
  if (b.read_from === "everyone") readFrom = null;
  else if (Array.isArray(b.read_from)) {
    readFrom = [...new Set(b.read_from.map((s) => String(s).trim().toLowerCase()))].sort();
    if (readFrom.length > MAX_READ_FROM) throw new AuthError(`read_from: at most ${MAX_READ_FROM}.`);
    const odd = readFrom.find((s) => !SENDER.test(s[0] === "@" ? `x${s}` : s));
    if (odd !== undefined) throw new AuthError(`read_from: "${odd.slice(0, 80)}" is not an email address or a domain like @github.com.`);
  } else if (b.read_from !== undefined && b.read_from !== null) throw new AuthError('read_from: "everyone", or a list of addresses and domains like @github.com.');
  const given = b.controller !== undefined && b.controller !== null && b.controller !== "";
  if (given && (typeof b.controller !== "string" || !isAddress(b.controller, { strict: false }))) throw new AuthError("controller: a 0x address.");
  return { inbox: to.address, senders, readFrom, controller: given ? getAddress(b.controller as string) : null, newAddress: b.new_address === true };
}

/** GET /api/remote/message: the exact text to sign. */
export function remoteMessageFor(url: URL): Response {
  const q = (k: string) => url.searchParams.get(k) ?? "";
  if (!isAddress(q("wallet"), { strict: false })) return fail(400, "wallet: the 0x address that signs.");
  if (!q("senders")) return fail(400, "senders: comma-separated email addresses, or none to turn remote control off.");
  let s: Setting;
  try {
    s = readSetting({ inbox: q("inbox"), senders: q("senders") === "none" ? [] : q("senders").split(","), read_from: q("read_from") === "" ? undefined : q("read_from") === "everyone" ? "everyone" : q("read_from") === "none" ? [] : q("read_from").split(","), controller: q("controller"), new_address: q("new_address") === "true" });
  } catch (e) {
    if (e instanceof AuthError) return fail(400, e.message);
    throw e;
  }
  const time = now(), wallet = getAddress(q("wallet"));
  return json(200, { inbox: s.inbox, senders: s.senders, read_from: s.readFrom === null ? "everyone" : s.readFrom, controller: s.controller, new_address: s.newAddress, wallet, time, message: remoteMessage(s, wallet, time), then: "POST /api/remote {inbox, senders, read_from, controller, new_address, wallet, time, signature}" });
}

/** The current setting, when `wallet` is the one that may change it; otherwise why not. */
async function controls(env: Env, inbox: string, wallet: string): Promise<{ old: Remote | null; refusal?: undefined } | { refusal: Response }> {
  const [box, old] = await Promise.all([
    env.DB.prepare("SELECT owner FROM inboxes WHERE address = ? AND status = 'active'").bind(inbox).first<{ owner: string }>(),
    getRemote(env, inbox),
  ]);
  if (!box) return { refusal: fail(404, "No such inbox, or it is closed.") };
  if (wallet.toLowerCase() !== (old?.controller ?? box.owner)) {
    return { refusal: fail(403, old ? "Only the controller wallet can open or change this inbox's settings. Use that wallet." : "Use the wallet that owns this inbox.") };
  }
  return { old };
}

const viewMessage = (inbox: string, wallet: string, time: number) => `messagebox.live: show the owner settings of ${inbox}\nwallet: ${getAddress(wallet)}\ntime: ${time}`;
const inboxOf = (v: unknown) => {
  const to = typeof v === "string" ? deliveryAddress(v.trim()) : null;
  return to && !to.reserved ? to.address : null;
};

/** GET /api/remote/view/message: refuses a wrong wallet before it signs anything. */
export async function viewMessageFor(url: URL, env: Env): Promise<Response> {
  const wallet = url.searchParams.get("wallet") ?? "", inbox = inboxOf(url.searchParams.get("inbox"));
  if (!isAddress(wallet, { strict: false })) return fail(400, "wallet: the 0x address that signs.");
  if (!inbox) return fail(400, "inbox: the inbox address, like johnny@messagebox.live.");
  const may = await controls(env, inbox, wallet);
  if (may.refusal) return may.refusal;
  const time = now();
  return json(200, { inbox, wallet: getAddress(wallet), time, message: viewMessage(inbox, wallet, time), then: "POST /api/remote/view {inbox, wallet, time, signature}" });
}

/** POST /api/remote/view: the current setting, for the wallet that may change it (it may hold no token). */
export async function viewRemote(env: Env, b: Record<string, unknown>): Promise<Response> {
  const inbox = inboxOf(b.inbox);
  if (!inbox) return fail(400, "inbox: the inbox address, like johnny@messagebox.live.");
  const signed = readSigned(b);
  await checkSigned(env, signed, viewMessage(inbox, signed.wallet, signed.time));
  const may = await controls(env, inbox, signed.wallet);
  if (may.refusal) return may.refusal;
  return json(200, { ...(await remoteStatus(env, inbox)), has_command_address: !!may.old?.tag_hash });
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
  const may = await controls(env, s.inbox, wallet);
  if (may.refusal) return may.refusal;
  const { old } = may;
  // No command address before someone may write to it.
  const tag = s.senders.length && (!old?.tag_hash || s.newAddress) ? newTag() : null;
  const readFrom = s.readFrom === undefined ? old?.read_from ?? null : s.readFrom;
  const controller = s.controller?.toLowerCase() ?? old?.controller ?? wallet;
  await env.DB.batch([
    // Only if nobody changed the controller since it was read.
    env.DB.prepare(
      `INSERT INTO remotes (inbox, senders, tag_hash, controller, updated_at, read_from) VALUES (?1, ?2, ?3, ?4, ?5, ?7)
       ON CONFLICT (inbox) DO UPDATE SET senders = ?2, tag_hash = ?3, controller = ?4, updated_at = ?5, read_from = ?7 WHERE remotes.controller = ?6`,
    ).bind(s.inbox, JSON.stringify(s.senders), tag ? await hashTag(s.inbox, tag) : old?.tag_hash ?? "", controller, now(), wallet, readFrom && JSON.stringify(readFrom)),
    // Instructions still waiting from someone who is no longer allowed stop being instructions.
    env.DB.prepare(`UPDATE messages SET trust = 'untrusted' WHERE inbox = ? AND trust = 'owner' AND lower(from_addr) NOT IN (${s.senders.map(() => "?").join(",") || "''"})`).bind(s.inbox, ...s.senders),
  ]);
  const [local, domain] = s.inbox.split("@");
  return json(200, {
    ...(await remoteStatus(env, s.inbox)),
    ...(tag
      ? { command_address: `${local}+do-${tag}@${domain}`, command_address_note: "Shown only once. Keep it private and save it as a contact: mail to it from an allowed sender is an instruction to the agent. Don't add others in copy." }
      : !s.senders.length ? {} : { command_address_note: "The command address did not change. Lost it? Set new_address to true for a new one." }),
  });
}

/** For the agent too, so it never includes the command address. */
export async function remoteStatus(env: Env, inbox: string) {
  const r = await getRemote(env, inbox);
  return { inbox, enabled: !!r?.senders.length, senders: r?.senders ?? [], read_from: r?.read_from ?? "everyone", controller: r ? getAddress(r.controller) : null };
}
