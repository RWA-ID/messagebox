import { ASI_DOMAIN, RESERVED, ROOT_DOMAIN } from "./config.js";

/** Local parts we sell: 3 to 32 of a-z 0-9 . _ -, starting and ending with a letter or digit. */
const PAID_LOCAL = /^[a-z0-9](?:[a-z0-9._-]{1,30})[a-z0-9]$/;
/** .asi labels that are also plain-ASCII email local parts (a .asi label can be Unicode; mail mostly can't). */
const ASI_LOCAL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class AddressError extends Error {}

/** "johnny" or "johnny@messagebox.live" -> "johnny@messagebox.live". Throws AddressError. */
export function paidAddress(input: string): string {
  const s = input.trim().toLowerCase();
  const local = s.endsWith(`@${ROOT_DOMAIN}`) ? s.slice(0, -ROOT_DOMAIN.length - 1) : s;
  if (local.includes("@")) throw new AddressError(`Addresses here end in @${ROOT_DOMAIN}.`);
  if (!PAID_LOCAL.test(local) || /[._-]{2}/.test(local)) {
    throw new AddressError("Use 3 to 32 characters: a-z, 0-9 and . _ - (not at the start or end, and not two in a row).");
  }
  if (RESERVED.has(local)) throw new AddressError(`${local}@ is reserved.`);
  return `${local}@${ROOT_DOMAIN}`;
}

/** "johnny.asi" -> its inbox "johnny@asi.messagebox.live". Only names directly under .asi. */
export function asiAddress(name: string): string {
  const m = /^([^.]+)\.asi$/.exec(name);
  if (!m) throw new AddressError("Only names directly under .asi (like johnny.asi) get an inbox, not subnames.");
  const label = m[1]!;
  if (!ASI_LOCAL.test(label)) throw new AddressError("This name has characters email addresses can't carry (only a-z, 0-9 and -).");
  if (RESERVED.has(label)) throw new AddressError(`${label}@ is reserved.`);
  return `${label}@${ASI_DOMAIN}`;
}

/**
 * Where an incoming message goes: the inbox address with any +tag removed, or null when the
 * domain isn't ours. Reserved names come back with `reserved: true`.
 */
export function deliveryAddress(to: string): { address: string; local: string; domain: string; reserved: boolean } | null {
  const at = to.lastIndexOf("@");
  if (at < 1) return null;
  const domain = to.slice(at + 1).toLowerCase();
  if (domain !== ROOT_DOMAIN && domain !== ASI_DOMAIN) return null;
  const local = to.slice(0, at).toLowerCase().split("+")[0]!;
  if (!local) return null;
  return { address: `${local}@${domain}`, local, domain, reserved: RESERVED.has(local) };
}
