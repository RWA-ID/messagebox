import { createAsiClient, normalizeAsiName } from "@asi-names/sdk";
import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { normalize } from "viem/ens";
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

/**
 * The Ethereum address a .asi or ENS name points to, or null when it has none (or the .asi name has
 * expired). Throws NameError on a name that isn't valid, anything else when the chain can't be read.
 */
export class NameError extends Error {}
export async function resolveName(env: Env, input: string): Promise<{ name: string; address: string | null }> {
  const isAsi = /\.asi$/i.test(input.trim());
  let name: string;
  try {
    name = isAsi ? normalizeName(input) : normalize(input.trim());
  } catch {
    throw new NameError("name: a name like you.eth or you.asi.");
  }
  if (!/^[^.\s]+(\.[^.\s]+)+$/.test(name)) throw new NameError("name: a name like you.eth or you.asi.");
  if (isAsi) {
    const client = createAsiClient(env.RPC_URL ? { rpcUrl: env.RPC_URL } : {});
    const [address, expiry] = await Promise.all([client.getAddress(name), client.getExpiry(name.split(".").slice(-2).join("."))]);
    return { name, address: expiry !== null && expiry > BigInt(now()) ? address : null };
  }
  const client = createPublicClient({ chain: mainnet, transport: http(env.RPC_URL) });
  return { name, address: await client.getEnsAddress({ name }) };
}
