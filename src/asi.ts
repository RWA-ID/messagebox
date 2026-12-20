import { createAsiClient, normalizeAsiName } from "@asi-names/sdk";
import { now, type Env } from "./config.js";

/** Throws on a name that isn't valid. */
export const normalizeName = (input: string) => normalizeAsiName(input.trim());

/**
 * Who controls `name` now (lowercase), or null when it is unregistered, expired or ownerless.
 * Throws when the chain can't be read, so a failed read is never taken for "not the owner".
 */
export async function asiOwner(env: Env, name: string): Promise<string | null> {
  const client = createAsiClient(env.RPC_URL ? { rpcUrl: env.RPC_URL } : {});
  const [{ owner }, expiry] = await Promise.all([client.getOwner(name), client.getExpiry(name)]);
  if (!owner || /^0x0{40}$/i.test(owner)) return null;
  if (expiry === null || expiry <= BigInt(now())) return null;
  return owner.toLowerCase();
}
