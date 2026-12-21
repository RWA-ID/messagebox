// Three ways to pay the same price: USDC on Base and USDG on Robinhood Chain (x402), OUSD on Tempo
// (MPP). Money goes straight to PAY_TO; this Worker holds no keys and pays no gas.
import { HTTPFacilitatorClient, decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "@x402/core/http";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { Challenge, Credential, Errors } from "mppx";
import { Mppx, Store, tempo } from "mppx/server";
import { createPublicClient, getAddress, http, keccak256, parseAbi, type Address, type Hex } from "viem";
import { ousd } from "viem/tokens";
import { usd, now, type Env } from "./config.js";

/** Long enough for a wallet that asks its user first. */
const X402_TIMEOUT_S = 600;

interface Rail { network: `eip155:${number}`; chainId: number; asset: Address; name: string; version: string; facilitator: string; rpc: string; label: string; blocksPerHour: bigint }

export const BASE: Rail = {
  network: "eip155:8453", chainId: 8453, asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", name: "USD Coin", version: "2",
  facilitator: "https://facilitator.payai.network", rpc: "https://base-rpc.publicnode.com", label: "USDC on Base", blocksPerHour: 18_000n,
};
export const ROBINHOOD: Rail = {
  network: "eip155:4663", chainId: 4663, asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", name: "Global Dollar", version: "1",
  facilitator: "https://x402fi.dev/api/facilitator", rpc: "https://rpc.mainnet.chain.robinhood.com", label: "USDG on Robinhood Chain", blocksPerHour: 36_000n,
};
const TEMPO_RPC = "https://rpc.tempo.xyz";

export const rails = (env: Env): Rail[] => (env.USDG_ENABLED === "true" ? [BASE, ROBINHOOD] : [BASE]);
export const railLabels = (env: Env) => [...rails(env).map((r) => `${r.label} (x402)`), "OUSD on Tempo (MPP)"];

/** What the agent is paying for. `scope` ties an MPP payment to it. */
export interface Charge {
  url: string; scope: string; cents: number; description: string;
  /** The x402 Bazaar discovery extension (`extensions.bazaar`): how to call this endpoint, for indexes such as Agentic Market and x402scan. */
  bazaar?: Record<string, unknown>;
}

/** "paid": the money moved. "refused": it did not and can't. "unknown": ask the chain later. */
export type Settled = { outcome: "paid"; tx: string; header?: [string, string] } | { outcome: "refused"; reason: string } | { outcome: "unknown"; tx?: string };

export interface Payment {
  /** Unique per payment: what can be spent only once. */
  key: string;
  rail: string;
  payer: string | null;
  nonce: string | null;
  tx: string | null;
  settleBy: number;
  /** null when the payment is good, otherwise why not. Moves no money. */
  verify(): Promise<string | null>;
  settle(): Promise<Settled>;
}

/** The payment is malformed or for something else: the message goes to the agent. */
export class PaymentError extends Error {}

// ---------------------------------------------------------------- offers (the 402)

function requirements(env: Env, rail: Rail, cents: number): PaymentRequirements {
  return {
    scheme: "exact",
    network: rail.network,
    asset: rail.asset,
    amount: String(cents * 10_000), // 6 decimals
    payTo: getAddress(env.PAY_TO),
    maxTimeoutSeconds: X402_TIMEOUT_S,
    extra: { name: rail.name, version: rail.version },
  };
}

const mpp = (env: Env) =>
  Mppx.create({
    methods: [
      tempo.charge({
        ...(env.MPP_TESTNET === "true" ? { testnet: true, currencies: ["0x20c0000000000000000000000000000000000000"] } : { currencies: [ousd] }),
        recipient: getAddress(env.PAY_TO),
        // The agent signs and we send it, so no money moves unless the purchase is confirmed first.
        supportedModes: ["pull"],
        store: Store.durableObject(env.MPPX_STORE as never, { replayShards: 4 }),
      }),
    ],
    realm: "messagebox.live",
    secretKey: env.MPP_SECRET_KEY,
  });

/** A 402 that x402 and MPP clients both understand. */
export async function paymentRequired(env: Env, charge: Charge, error?: string, opts: { x402Only?: boolean } = {}): Promise<Response> {
  const body = {
    x402Version: 2,
    error: error ?? "Payment required",
    resource: { url: charge.url, description: charge.description, mimeType: "application/json" },
    accepts: rails(env).map((r) => requirements(env, r, charge.cents)),
    ...(charge.bazaar ? { extensions: { bazaar: charge.bazaar } } : {}),
  };
  const headers: Record<string, string> = { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(body as never), "Cache-Control": "no-store" };
  if (opts.x402Only) return Response.json({ ...body, price_usd: usd(charge.cents), pay_with: railLabels(env).filter((r) => r.includes("x402")) }, { status: 402, headers });
  const challenge = await mpp(env).challenge.tempo.charge({
    amount: usd(charge.cents),
    description: charge.description,
    scope: charge.scope,
    expires: new Date(Date.now() + X402_TIMEOUT_S * 1000).toISOString(),
  });
  return Response.json({ ...body, price_usd: usd(charge.cents), pay_with: railLabels(env) }, {
    status: 402,
    headers: {
      "PAYMENT-REQUIRED": encodePaymentRequiredHeader(body as never),
      "WWW-Authenticate": Challenge.serialize(challenge as never),
      "Cache-Control": "no-store",
    },
  });
}

// ---------------------------------------------------------------- reading a payment

/** The amount an x402 payment header offers, in cents. Throws PaymentError when unreadable. */
export function paidCents(req: Request): number {
  try {
    const p = decodePaymentSignatureHeader((req.headers.get("PAYMENT-SIGNATURE") ?? req.headers.get("X-PAYMENT"))!);
    const atomic = Number(p.accepted.amount);
    if (!Number.isInteger(atomic) || atomic % 10_000) throw new Error();
    return atomic / 10_000;
  } catch {
    throw new PaymentError("The x402 payment header could not be read.");
  }
}

/** null: the request carries no payment. */
export function readPayment(env: Env, req: Request, charge: Charge): Payment | null {
  const x402 = req.headers.get("PAYMENT-SIGNATURE") ?? req.headers.get("X-PAYMENT");
  if (x402) return readX402(env, x402, charge);
  const auth = req.headers.get("Authorization");
  if (auth && /^payment\s/i.test(auth)) return readMpp(env, auth, charge);
  return null;
}

function readX402(env: Env, header: string, charge: Charge): Payment {
  let payload: PaymentPayload;
  try {
    payload = decodePaymentSignatureHeader(header);
  } catch {
    throw new PaymentError("The x402 payment header could not be read.");
  }
  if (payload?.x402Version !== 2 || !payload.accepted) throw new PaymentError("Use x402 version 2.");
  const rail = rails(env).find((r) => r.network === payload.accepted.network);
  if (!rail) throw new PaymentError(`Payments on ${payload.accepted.network} are not accepted here.`);
  const want = requirements(env, rail, charge.cents);
  const got = payload.accepted;
  if (got.scheme !== want.scheme || got.amount !== want.amount || got.asset?.toLowerCase() !== want.asset.toLowerCase() || got.payTo?.toLowerCase() !== want.payTo.toLowerCase()) {
    throw new PaymentError("The payment does not match the price, token or recipient of this purchase.");
  }
  // x402 does not sign the URL. Refuse a payment made out to another one when the client says so.
  if (payload.resource?.url && payload.resource.url !== charge.url) throw new PaymentError("The payment is for a different URL.");
  const a = (payload.payload as { authorization?: { from?: string; nonce?: string; validBefore?: string } }).authorization;
  if (!a?.from || !/^0x[0-9a-f]{40}$/i.test(a.from) || !a.nonce || !/^0x[0-9a-f]{64}$/i.test(a.nonce) || !/^\d{1,15}$/.test(String(a.validBefore))) {
    throw new PaymentError("Only EIP-3009 (transferWithAuthorization) x402 payments are accepted.");
  }
  // A payment that stays valid for days would keep an unclear settlement open just as long.
  if (Number(a.validBefore) > now() + 3600) throw new PaymentError("The payment is valid for too long. Sign it with validBefore at most 1 hour ahead.");
  const facilitator = new HTTPFacilitatorClient({ url: rail.facilitator });
  return {
    key: `${rail.network}:${a.from}:${a.nonce}`.toLowerCase(),
    rail: rail.network,
    payer: getAddress(a.from),
    nonce: a.nonce.toLowerCase(),
    tx: null,
    settleBy: Number(a.validBefore),
    async verify() {
      const r = await facilitator.verify(payload, want);
      return r.isValid ? null : (r.invalidMessage ?? r.invalidReason ?? "The payment is not valid.");
    },
    async settle() {
      try {
        const r = await facilitator.settle(payload, want);
        if (r.success && r.transaction) {
          return { outcome: "paid", tx: r.transaction, header: ["PAYMENT-RESPONSE", btoa(JSON.stringify(r))] };
        }
        console.warn("x402 settle refused", rail.network, r.errorReason);
        // No transaction was sent. With one, only the chain knows how it ended.
        if (!r.transaction) return { outcome: "refused", reason: r.errorReason ?? "The payment could not be settled." };
        return { outcome: "unknown", tx: r.transaction };
      } catch (e) {
        console.error("x402 settle error", rail.network, String(e));
        return { outcome: "unknown" };
      }
    },
  };
}

function readMpp(env: Env, header: string, charge: Charge): Payment {
  let cred: Credential.Credential<{ type?: string; signature?: Hex }>;
  try {
    cred = Credential.deserialize(header);
  } catch {
    throw new PaymentError("The MPP payment header could not be read.");
  }
  const signed = cred.payload?.signature;
  if (cred.payload?.type !== "transaction" || !signed) throw new PaymentError("Send a signed Tempo transaction (MPP pull mode), not a transaction hash.");
  const options = { scope: charge.scope, request: { amount: usd(charge.cents) } };
  const server = mpp(env);
  return {
    key: `mpp:${cred.challenge.id}`,
    rail: "tempo",
    payer: null,
    nonce: null,
    tx: keccak256(signed),
    settleBy: now() + 120, // clients sign these for 25 seconds
    async verify() {
      try {
        const v = await server.validateCredential(cred, options);
        this.payer = v.payer ?? null;
        return null;
      } catch (e) {
        if (e instanceof Errors.PaymentError) return e.message;
        throw e;
      }
    },
    async settle() {
      try {
        const r = await server.broadcastCredential(cred, options);
        return { outcome: "paid", tx: r.reference };
      } catch (e) {
        if (e instanceof Errors.BroadcastOutcomeUnknownError) return { outcome: "unknown", tx: e.transactionHash };
        console.warn("mpp settle failed", String(e));
        if (e instanceof Errors.PaymentError) return { outcome: "refused", reason: e.message };
        return { outcome: "unknown" };
      }
    },
  };
}

// ---------------------------------------------------------------- asking the chain

export interface OpenPayment { rail: string; payer: string | null; nonce: string | null; tx: string | null; settle_by: number }

const AUTH_STATE = parseAbi(["function authorizationState(address authorizer, bytes32 nonce) view returns (bool)"]);
const AUTH_EVENTS = parseAbi([
  "event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)",
  "event AuthorizationCanceled(address indexed authorizer, bytes32 indexed nonce)",
]);

/** How an unclear payment ended: its transaction hash, "never" if it can no longer land, null if still open. Throws when the chain can't be read. */
export async function lookUp(env: Env, p: OpenPayment): Promise<string | null> {
  const late = now() > p.settle_by + 120;
  const open = late ? "never" : null;
  if (p.rail === "tempo") {
    const res = await fetch(TEMPO_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [p.tx] }),
    });
    const r = (await res.json()) as { result?: { status: string } | null; error?: unknown };
    if (!res.ok || r.error || r.result === undefined) throw new Error("Tempo RPC failed");
    return r.result ? (r.result.status === "0x1" ? p.tx! : "never") : open;
  }
  const rail = [BASE, ROBINHOOD].find((r) => r.network === p.rail);
  if (!rail || !p.payer || !p.nonce) throw new Error(`can't look up a ${p.rail} payment`);
  const client = createPublicClient({ transport: http(rail === BASE ? (env.BASE_RPC_URL ?? rail.rpc) : rail.rpc) });
  const args = [p.payer as Address, p.nonce as Hex] as const;
  if (!(await client.readContract({ address: rail.asset, abi: AUTH_STATE, functionName: "authorizationState", args }))) return open;
  // Used (it paid us) or cancelled by the payer: the event says which.
  const tip = await client.getBlockNumber();
  const step = 9_000n;
  const nonce = p.nonce.toLowerCase();
  for (let to = tip, i = 0; i < 8 && to > tip - 2n * rail.blocksPerHour; to -= step, i++) {
    const range = { address: rail.asset, args: { authorizer: args[0], nonce: args[1] }, fromBlock: to - step + 1n, toBlock: to } as const;
    const [used, cancelled] = await Promise.all([
      client.getLogs({ ...range, event: AUTH_EVENTS[0] }),
      client.getLogs({ ...range, event: AUTH_EVENTS[1] }),
    ]);
    const hit = used.find((l) => l.args.nonce?.toLowerCase() === nonce);
    if (hit) return hit.transactionHash;
    if (cancelled.some((l) => l.args.nonce?.toLowerCase() === nonce)) return "never";
  }
  throw new Error(`${p.rail} payment ${p.nonce} is spent, but its event was not found`);
}
