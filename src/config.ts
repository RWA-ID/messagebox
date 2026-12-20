export interface Env {
  DB: D1Database;
  MAIL: R2Bucket;
  MPPX_STORE: DurableObjectNamespace;
  /** Per-IP limit on the paid and signed endpoints. */
  WRITES?: RateLimit;
  PAY_TO: string;
  USDG_ENABLED: string;
  MPP_SECRET_KEY: string;
  /** Ethereum mainnet, for .asi owners and contract-wallet signatures. Falls back to a public RPC. */
  RPC_URL?: string;
  BASE_RPC_URL?: string;
  /** postmaster@, abuse@ and contact@ on both domains go here. A verified Email Routing destination. */
  ADMIN_EMAIL?: string;
  /** Local testing only: takes pathUSD on Tempo's test network instead of OUSD. */
  MPP_TESTNET?: string;
}

export const ORIGIN = "https://messagebox.live";
export const ROOT_DOMAIN = "messagebox.live";
export const ASI_DOMAIN = "asi.messagebox.live";

/** One year, one price in every currency. */
export const TIERS = {
  inbox: { inboxes: 1, cents: 500, label: "Inbox" },
  builder: { inboxes: 10, cents: 2900, label: "Builder" },
  fleet: { inboxes: 150, cents: 24900, label: "Fleet" },
} as const;
export type Tier = keyof typeof TIERS;
export const isTier = (t: string | null): t is Tier => !!t && Object.hasOwn(TIERS, t);

export const MB = 1024 * 1024;
/** Per inbox. Mail past these limits is refused at the door, so it costs nothing to store. */
export const LIMITS = {
  storageBytes: 1024 * MB,
  messageBytes: 10 * MB,
  messagesPerDay: 500,
  keepDays: 30,
} as const;

export const YEAR_S = 365 * 86400;
/** An expired plan keeps receiving this long, so a late renewal loses nothing. */
export const GRACE_S = 30 * 86400;
/** A signed request is good for this long. */
export const SIGNATURE_S = 300;
/** A .asi inbox's owner is checked against the chain at least this often. */
export const ASI_CHECK_S = 86400;
/** Tokens kept per wallet; making another drops the oldest. */
export const MAX_TOKENS = 10;

/**
 * Never given out, on either domain. Certificate authorities send domain-validation mail to the
 * first five: whoever reads them can get a TLS certificate for messagebox.live.
 */
export const RESERVED = new Set([
  "admin", "administrator", "hostmaster", "postmaster", "webmaster",
  "abuse", "security", "noc", "root", "ssl-admin", "ssladmin", "it", "info", "support", "help",
  "billing", "sales", "contact", "team", "hello", "mail", "email", "inbox", "noreply", "no-reply",
  "mailer-daemon", "bounce", "bounces", "dmarc", "api", "www", "ftp", "smtp", "imap", "pop",
  "messagebox", "asi", "asinames", "official", "staff", "owner", "legal", "privacy", "compliance",
]);

export const now = () => Math.floor(Date.now() / 1000);
export const usd = (cents: number) => (cents / 100).toFixed(2);
export const iso = (s: number) => new Date(s * 1000).toISOString();
