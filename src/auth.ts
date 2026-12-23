// Two ways to prove who you are. A token (Bearer mb_...) for everyday reads, which an agent keeps as a
// secret. A wallet signature, single use, to get a token when you have none or lost it, and to
// claim a .asi inbox. Tokens are stored only as SHA-256.
import { createPublicClient, getAddress, http, isAddress, recoverMessageAddress, type Hex } from "viem";
import { mainnet } from "viem/chains";
import { MAX_TOKENS, SIGNATURE_S, now, type Env } from "./config.js";

export class AuthError extends Error {}

export const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A new token for `owner`. Keeps the newest MAX_TOKENS per wallet. Returns the token, shown once. */
export async function issueToken(env: Env, owner: string): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = `mb_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  const o = owner.toLowerCase();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tokens (hash, owner, created_at) VALUES (?, ?, ?)").bind(await sha256(token), o, now()),
    env.DB.prepare(`DELETE FROM tokens WHERE owner = ? AND hash NOT IN (SELECT hash FROM tokens WHERE owner = ? ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_TOKENS})`).bind(o, o),
  ]);
  return token;
}

/** The wallet behind the request's Bearer token. Throws AuthError. */
export async function tokenOwner(env: Env, req: Request): Promise<string> {
  const m = /^Bearer\s+(mb_[A-Za-z0-9_-]{20,80})$/.exec(req.headers.get("Authorization") ?? "");
  if (!m) throw new AuthError("Send your token: Authorization: Bearer mb_...  (lost it? POST /api/token with a wallet signature)");
  const row = await env.DB.prepare("SELECT owner FROM tokens WHERE hash = ?").bind(await sha256(m[1]!)).first<{ owner: string }>();
  if (!row) throw new AuthError("This token is not valid (revoked, or one of more than 10 for this wallet).");
  return row.owner;
}

export interface Signed { wallet: string; time: number; signature: Hex }

/** Reads {wallet, time, signature} from a JSON body. Throws AuthError. */
export function readSigned(body: Record<string, unknown>): Signed {
  const { wallet, time, signature } = body;
  if (typeof wallet !== "string" || !isAddress(wallet)) throw new AuthError("wallet: the 0x address that signs.");
  if (typeof time !== "number" || !Number.isInteger(time)) throw new AuthError("time: unix seconds, the same number as in the signed message.");
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) throw new AuthError("signature: the 0x signature of the message (EIP-191, personal_sign).");
  return { wallet: getAddress(wallet), time, signature: signature as Hex };
}

export const tokenMessage = (wallet: string, time: number) => `messagebox.live: new API token\nwallet: ${getAddress(wallet)}\ntime: ${time}`;
export const claimMessage = (name: string, wallet: string, time: number) => `messagebox.live: claim the inbox of ${name}\nwallet: ${getAddress(wallet)}\ntime: ${time}`;

/**
 * Checks that `s.wallet` signed `message`, recently, and that this signature wasn't used before.
 * Plain wallets are checked here; contract wallets (a Safe) through Ethereum mainnet (ERC-1271).
 */
export async function checkSigned(env: Env, s: Signed, message: string): Promise<void> {
  if (Math.abs(now() - s.time) > SIGNATURE_S) throw new AuthError(`The signed time is more than ${SIGNATURE_S / 60} minutes off. Sign again with the current unix time.`);
  let ok = false;
  try {
    ok = (await recoverMessageAddress({ message, signature: s.signature })).toLowerCase() === s.wallet.toLowerCase();
  } catch {
    // not a plain 65-byte signature: maybe a contract wallet's
  }
  if (!ok) {
    const client = createPublicClient({ chain: mainnet, transport: http(env.RPC_URL) });
    ok = await client.verifyMessage({ address: s.wallet as Hex, message, signature: s.signature }).catch(() => false);
  }
  if (!ok) throw new AuthError(`The signature does not match. Sign exactly this message with ${s.wallet}:\n${message}`);
  const used = await env.DB.prepare("INSERT OR IGNORE INTO signatures (hash, used_at) VALUES (?, ?)").bind(await sha256(s.signature.toLowerCase()), now()).run();
  if (!used.meta.changes) throw new AuthError("This signature was already used. Sign again with the current time.");
}
