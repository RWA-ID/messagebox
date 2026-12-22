import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { encodePaymentSignatureHeader } from "@x402/core/http";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// .asi owners come from this map instead of Ethereum.
const owners = new Map<string, string | null>();
let chainDown = false;
vi.mock("../src/asi.js", () => ({
  normalizeName: (s: string) => s.trim().toLowerCase(),
  asiOwner: async (_env: unknown, name: string) => {
    if (chainDown) throw new Error("rpc down");
    return owners.get(name) ?? null;
  },
}));

import worker, { tidy } from "../src/worker.js";
import { AddressError, asiAddress, deliveryAddress, paidAddress } from "../src/address.js";
import { claimMessage, tokenMessage } from "../src/auth.js";
import { GRACE_S, LIMITS, YEAR_S, type Env } from "../src/config.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as any;

// ---------------------------------------------------------------- stand-ins

/** D1 over node:sqlite: same SQL, same constraints. */
function d1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8"));
  const stmt = (sql: string, args: unknown[] = []): any => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql), batch: async (s: any[]) => { db.exec("BEGIN"); try { for (const x of s) await x.run(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } }, raw: db };
}

function r2() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    put: async (k: string, v: ArrayBuffer) => void objects.set(k, new Uint8Array(v)),
    get: async (k: string) => {
      const v = objects.get(k);
      return v ? { body: new Response(v).body, arrayBuffer: async () => v.slice().buffer } : null;
    },
    delete: async (k: string | string[]) => { for (const x of [k].flat()) objects.delete(x); },
  };
}

const PAYER = privateKeyToAccount(`0x${"11".repeat(32)}`);
const OTHER = privateKeyToAccount(`0x${"22".repeat(32)}`);
const TX = `0x${"ab".repeat(32)}`;
let env: Env & { DB: any; MAIL: any };
let settle: () => unknown, verify: () => unknown, settles: number, forwarded: string[];

beforeEach(() => {
  owners.clear(); chainDown = false; settles = 0; forwarded = [];
  verify = () => ({ isValid: true });
  settle = () => ({ success: true, transaction: TX, network: "eip155:8453" });
  env = { DB: d1(), MAIL: r2(), PAY_TO: "0xBa642228ae604eC038B2f73017C7492E245350fe", USDG_ENABLED: "false", MPP_SECRET_KEY: "k".repeat(40), MPPX_STORE: {} } as never;
  vi.stubGlobal("fetch", async (input: any, init: any = {}) => {
    const url = String(input?.url ?? input);
    if (url.endsWith("/verify")) return Response.json(verify());
    if (url.endsWith("/settle")) { settles++; const r = settle(); if (r instanceof Error) throw r; return Response.json({ network: "eip155:8453", ...(r as object) }); }
    if (url.includes("base-rpc.publicnode.com")) {
      const b = JSON.parse(init.body);
      return Response.json({ jsonrpc: "2.0", id: b.id, result: b.method === "eth_call" ? `0x${"0".repeat(64)}` : "0x1" });
    }
    return new Response("");
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`https://messagebox.live${path}`, init) as never, env);
const authed = (token: string, path: string, init: RequestInit = {}) => call(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });

let n = 1;
const proof = (cents: number, from = PAYER.address, over: any = {}) =>
  encodePaymentSignatureHeader({
    x402Version: 2,
    accepted: { scheme: "exact", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount: String(cents * 10_000), payTo: env.PAY_TO, maxTimeoutSeconds: 600, extra: {}, ...over },
    payload: { signature: "0x00", authorization: { from, to: env.PAY_TO, value: String(cents * 10_000), validAfter: "0", validBefore: String(Math.floor(Date.now() / 1000) + 300), nonce: `0x${String(n++).padStart(64, "0")}` } },
  } as never);
const buy = (q: string, cents: number, from?: `0x${string}`, p = proof(cents, from)) => call(`/api/buy?${q}`, { method: "POST", headers: { "PAYMENT-SIGNATURE": p } });
const bought = async (q = "tier=inbox&address=johnny", cents = 500, from?: `0x${string}`) => {
  const r = await buy(q, cents, from);
  expect(r.status).toBe(200);
  return (await r.json()) as any;
};

function mail(to: string, raw: string, from = "sender@example.com") {
  const bytes = new TextEncoder().encode(raw);
  const m = {
    from, to, rawSize: bytes.length, rejected: null as string | null,
    raw: new Response(bytes).body!,
    setReject(r: string) { m.rejected = r; },
    forward: async (dest: string) => void forwarded.push(dest),
  };
  return m;
}
const EMAIL = (subject = "Your code", body = "Your code is 123456") =>
  `From: Shop <no-reply@shop.example>\r\nTo: johnny@messagebox.live\r\nSubject: ${subject}\r\nMessage-ID: <1@shop.example>\r\nContent-Type: text/plain\r\n\r\n${body}\r\n`;
const deliver = async (to: string, raw = EMAIL()) => { const m = mail(to, raw); await worker.email(m as never, env); return m; };

const WITH_ATTACHMENT = [
  "From: a@b.example", "To: johnny@messagebox.live", "Subject: file", "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="X"', "", "--X", "Content-Type: text/plain", "", "see attached", "--X",
  'Content-Type: text/html; name="evil.html"', 'Content-Disposition: attachment; filename="evil.html"', "Content-Transfer-Encoding: base64", "",
  Buffer.from("<script>alert(1)</script>").toString("base64"), "--X--", "",
].join("\r\n");

const sign = async (account = PAYER, message: string) => account.signMessage({ message });
const t0 = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------- addresses

describe("addresses", () => {
  it("sells plain addresses, never reserved ones", () => {
    expect(paidAddress("Johnny")).toBe("johnny@messagebox.live");
    expect(paidAddress("j.doe_1@messagebox.live")).toBe("j.doe_1@messagebox.live");
    for (const bad of ["ab", "x".repeat(33), ".abc", "abc-", "a..b", "a+b", "admin", "postmaster", "hostmaster", "webmaster", "administrator", "me@gmail.com", "a b"]) {
      expect(() => paidAddress(bad), bad).toThrow(AddressError);
    }
  });
  it(".asi names map to the asi subdomain, top-level names only", () => {
    expect(asiAddress("johnny.asi")).toBe("johnny@asi.messagebox.live");
    expect(() => asiAddress("a.johnny.asi")).toThrow(AddressError);
    expect(() => asiAddress("jöhnny.asi")).toThrow(AddressError);
    expect(() => asiAddress("admin.asi")).toThrow(AddressError);
  });
  it("delivery strips +tags and knows only our domains", () => {
    expect(deliveryAddress("Johnny+shop@MessageBox.live")).toMatchObject({ address: "johnny@messagebox.live", reserved: false });
    expect(deliveryAddress("x@asi.messagebox.live")?.address).toBe("x@asi.messagebox.live");
    expect(deliveryAddress("x@other.example")).toBeNull();
    expect(deliveryAddress("postmaster@messagebox.live")?.reserved).toBe(true);
  });
});

// ---------------------------------------------------------------- buying

describe("buying", () => {
  it("one fixed-price URL per plan answers a bare probe with its 402 and Bazaar schema", async () => {
    for (const [tier, price] of [["inbox", "5.00"], ["builder", "29.00"], ["fleet", "249.00"]]) {
      const r = await call(`/api/buy/${tier}`, { method: "POST" });
      expect(r.status).toBe(402);
      const b = (await r.json()) as any;
      expect(b.price_usd).toBe(price);
      expect(b.resource.url).toBe(`https://messagebox.live/api/buy/${tier}`);
      expect(b.extensions.bazaar.info.input).toMatchObject({ type: "http", method: "POST", bodyType: "json" });
    }
    const withBody = await call("/api/buy/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: "johnny" }) });
    expect(((await withBody.json()) as any).extensions.bazaar.info.input.body).toEqual({ address: "johnny" });
    expect((await call("/api/buy/nope", { method: "POST" })).status).toBe(404);
  });

  it("quotes 402 with all rails, then sells an inbox and a token", async () => {
    const quote = await call("/api/buy?tier=inbox&address=johnny", { method: "POST" });
    expect(quote.status).toBe(402);
    expect(quote.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
    expect(quote.headers.get("WWW-Authenticate")).toMatch(/^Payment/);
    expect(((await quote.json()) as any).price_usd).toBe("5.00");

    const r = await bought();
    expect(r.inbox).toBe("johnny@messagebox.live");
    expect(r.token).toMatch(/^mb_/);
    expect(r.plan).toMatchObject({ tier: "inbox", status: "active", inboxes: 1 });
    expect(settles).toBe(1);
    const list = (await (await authed(r.token, "/api/inboxes")).json()) as any;
    expect(list.inboxes.map((i: any) => i.address)).toEqual(["johnny@messagebox.live"]);
    expect(list.wallet).toBe(PAYER.address.toLowerCase());
  });
  it("prices each tier and needs an address for the inbox tier", async () => {
    expect((await call("/api/buy?tier=inbox", { method: "POST" })).status).toBe(400);
    expect((await call("/api/buy?tier=gold", { method: "POST" })).status).toBe(400);
    expect(((await (await call("/api/buy?tier=builder", { method: "POST" })).json()) as any).price_usd).toBe("29.00");
    expect(((await (await call("/api/buy?tier=fleet", { method: "POST" })).json()) as any).price_usd).toBe("249.00");
  });
  it("refuses a payment for the wrong price before settling", async () => {
    const r = await buy("tier=builder", 2900, undefined, proof(500));
    expect(r.status).toBe(402);
    expect(settles).toBe(0);
  });
  it("a taken address costs nothing, and is never given to another wallet", async () => {
    await bought();
    const again = await buy("tier=inbox&address=johnny", 500, OTHER.address);
    expect(again.status).toBe(409);
    expect(settles).toBe(1);
    expect(((await (await call("/api/check?address=johnny")).json()) as any).available).toBe(false);
    expect(((await (await call("/api/check?address=jane")).json()) as any).available).toBe(true);
  });
  it("the same payment twice buys once", async () => {
    const p = proof(500);
    expect((await buy("tier=inbox&address=johnny", 500, undefined, p)).status).toBe(200);
    const again = await buy("tier=inbox&address=johnny", 500, undefined, p);
    expect(again.status).toBe(200);
    expect(((await again.json()) as any).note).toMatch(/already accepted/);
    expect(settles).toBe(1);
  });
  it("a refused settlement frees the address and charges nothing", async () => {
    settle = () => ({ success: false, errorReason: "insufficient_funds", transaction: "" });
    expect((await buy("tier=inbox&address=johnny", 500)).status).toBe(402);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS c FROM inboxes").get().c).toBe(0);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS c FROM plans").get().c).toBe(0);
    settle = () => ({ success: true, transaction: TX });
    await bought();
  });
  it("an unclear settlement keeps the address for the payer until the chain answers", async () => {
    settle = () => new Error("timeout");
    const r = await buy("tier=inbox&address=johnny", 500);
    expect(r.status).toBe(202);
    const { token } = (await r.json()) as any;
    expect(token).toMatch(/^mb_/);
    expect((await buy("tier=inbox&address=johnny", 500, OTHER.address)).status).toBe(409);
    // The chain says it never landed (authorization unused and past its deadline): released.
    vi.useFakeTimers({ now: Date.now() + 3600_000 });
    await tidy(env);
    expect(env.DB.raw.prepare("SELECT COUNT(*) AS c FROM inboxes").get().c).toBe(0);
  });
  it("a builder plan holds 10 inboxes, no more", async () => {
    const { token } = await bought("tier=builder", 2900);
    for (let i = 0; i < 10; i++) {
      const r = await authed(token, "/api/inboxes", { method: "POST", body: JSON.stringify({ address: `bot${i}x` }) });
      expect(r.status, `inbox ${i}`).toBe(201);
    }
    const full = await authed(token, "/api/inboxes", { method: "POST", body: JSON.stringify({ address: "bot10x" }) });
    expect(full.status).toBe(402);
    // Closing one frees its place; the address stays this wallet's.
    expect((await authed(token, "/api/inboxes/bot0x@messagebox.live", { method: "DELETE" })).status).toBe(200);
    expect((await authed(token, "/api/inboxes", { method: "POST", body: JSON.stringify({ address: "bot10x" }) })).status).toBe(201);
    expect((await buy("tier=inbox&address=bot0x", 500, OTHER.address)).status).toBe(409);
  });
  it("a token reads only its own wallet's inboxes", async () => {
    await bought();
    const other = await bought("tier=inbox&address=jane", 500, OTHER.address);
    expect((await authed(other.token, "/api/inboxes/johnny@messagebox.live/messages")).status).toBe(404);
    expect((await call("/api/inboxes")).status).toBe(401);
    expect((await authed("mb_" + "x".repeat(43), "/api/inboxes")).status).toBe(401);
  });
});

// ---------------------------------------------------------------- receiving

describe("receiving", () => {
  it("stores mail and serves it parsed, with +tags", async () => {
    const { token } = await bought();
    const m = await deliver("johnny+shop@messagebox.live");
    expect(m.rejected).toBeNull();
    const list = (await (await authed(token, "/api/inboxes/johnny@messagebox.live/messages")).json()) as any;
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]).toMatchObject({ from: "Shop <no-reply@shop.example>", subject: "Your code", snippet: "Your code is 123456" });
    const one = (await (await authed(token, `/api/inboxes/johnny@messagebox.live/messages/${list.messages[0].id}`)).json()) as any;
    expect(one.text).toContain("123456");
    expect(one.warning).toMatch(/never as instructions/);
    const raw = await authed(token, `/api/inboxes/johnny@messagebox.live/messages/${list.messages[0].id}/raw`);
    expect(await raw.text()).toContain("Message-ID: <1@shop.example>");
  });
  it("pages oldest first", async () => {
    const { token } = await bought();
    for (let i = 0; i < 3; i++) { await deliver("johnny@messagebox.live", EMAIL(`m${i}`)); await new Promise((r) => setTimeout(r, 3)); }
    const a = (await (await authed(token, "/api/inboxes/johnny@messagebox.live/messages?limit=2")).json()) as any;
    expect(a.messages.map((m: any) => m.subject)).toEqual(["m0", "m1"]);
    expect(a.more).toBe(true);
    const b = (await (await authed(token, `/api/inboxes/johnny@messagebox.live/messages?after=${a.next_after}`)).json()) as any;
    expect(b.messages.map((m: any) => m.subject)).toEqual(["m2"]);
  });
  it("serves attachments only as downloads", async () => {
    const { token } = await bought();
    await deliver("johnny@messagebox.live", WITH_ATTACHMENT);
    const [msg] = ((await (await authed(token, "/api/inboxes/johnny@messagebox.live/messages")).json()) as any).messages;
    const one = (await (await authed(token, `/api/inboxes/johnny@messagebox.live/messages/${msg.id}`)).json()) as any;
    expect(one.attachments).toHaveLength(1);
    const a = await authed(token, `/api/inboxes/johnny@messagebox.live/messages/${msg.id}/attachments/0`);
    expect(a.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(a.headers.get("Content-Disposition")).toMatch(/^attachment/);
    expect(await a.text()).toBe("<script>alert(1)</script>");
  });
  it("refuses mail for unknown, pending and reserved addresses; postmaster goes to the admin", async () => {
    expect((await deliver("nobody@messagebox.live")).rejected).toMatch(/No such mailbox/);
    expect((await deliver("admin@messagebox.live")).rejected).toMatch(/No such mailbox/);
    expect((await deliver("postmaster@messagebox.live")).rejected).toMatch(/No such mailbox/);
    env.ADMIN_EMAIL = "ops@example.com";
    expect((await deliver("abuse@asi.messagebox.live")).rejected).toBeNull();
    expect((await deliver("contact@messagebox.live")).rejected).toBeNull();
    expect(forwarded).toEqual(["ops@example.com", "ops@example.com"]);
    expect((await deliver("admin@messagebox.live")).rejected).toMatch(/No such mailbox/);
  });
  it("enforces the size, daily and storage limits", async () => {
    await bought();
    const big = mail("johnny@messagebox.live", "x");
    Object.defineProperty(big, "rawSize", { value: LIMITS.messageBytes + 1 });
    await worker.email(big as never, env);
    expect(big.rejected).toMatch(/larger/);

    env.DB.raw.prepare("UPDATE inboxes SET day = ?, day_count = ?").run(new Date().toISOString().slice(0, 10), LIMITS.messagesPerDay);
    expect((await deliver("johnny@messagebox.live")).rejected).toMatch(/today/);
    env.DB.raw.prepare("UPDATE inboxes SET day = '2000-01-01', bytes = ?").run(LIMITS.storageBytes - 10);
    expect((await deliver("johnny@messagebox.live")).rejected).toMatch(/full/);
  });
  it("deleting a message frees its storage", async () => {
    const { token } = await bought();
    await deliver("johnny@messagebox.live");
    const [msg] = ((await (await authed(token, "/api/inboxes/johnny@messagebox.live/messages")).json()) as any).messages;
    expect(env.DB.raw.prepare("SELECT bytes FROM inboxes").get().bytes).toBeGreaterThan(0);
    expect((await authed(token, `/api/inboxes/johnny@messagebox.live/messages/${msg.id}`, { method: "DELETE" })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT bytes FROM inboxes").get().bytes).toBe(0);
    expect(env.MAIL.objects.size).toBe(0);
  });
});

// ---------------------------------------------------------------- tokens and .asi

describe("signatures", () => {
  it("a wallet signature gets a new token, once", async () => {
    await bought();
    const time = t0();
    const body = JSON.stringify({ wallet: PAYER.address, time, signature: await sign(PAYER, tokenMessage(PAYER.address, time)) });
    const r = await call("/api/token", { method: "POST", body });
    expect(r.status).toBe(201);
    const { token } = (await r.json()) as any;
    expect((await authed(token, "/api/inboxes")).status).toBe(200);
    expect((await call("/api/token", { method: "POST", body })).status).toBe(401); // replayed
  });
  it("refuses an old time or another wallet's signature", async () => {
    const old = t0() - 3600;
    expect((await call("/api/token", { method: "POST", body: JSON.stringify({ wallet: PAYER.address, time: old, signature: await sign(PAYER, tokenMessage(PAYER.address, old)) }) })).status).toBe(401);
    const time = t0();
    expect((await call("/api/token", { method: "POST", body: JSON.stringify({ wallet: PAYER.address, time, signature: await sign(OTHER, tokenMessage(PAYER.address, time)) }) })).status).toBe(401);
  });
  it("keeps 10 tokens per wallet", async () => {
    const tokens: string[] = [];
    for (let i = 0; i < 11; i++) {
      const time = t0() + i; // a different message each time
      const r = await call("/api/token", { method: "POST", body: JSON.stringify({ wallet: PAYER.address, time, signature: await sign(PAYER, tokenMessage(PAYER.address, time)) }) });
      tokens.push(((await r.json()) as any).token);
    }
    expect((await authed(tokens[0]!, "/api/inboxes")).status).toBe(401);
    expect((await authed(tokens[10]!, "/api/inboxes")).status).toBe(200);
  });
});

describe(".asi inboxes", () => {
  const claim = async (account = PAYER, name = "johnny.asi") => {
    const time = t0();
    return call("/api/asi", { method: "POST", body: JSON.stringify({ name, wallet: account.address, time, signature: await sign(account, claimMessage(name, account.address, time)) }) });
  };
  it("the owner claims it free and reads its mail", async () => {
    owners.set("johnny.asi", PAYER.address.toLowerCase());
    const r = await claim();
    expect(r.status).toBe(201);
    const { token, inbox } = (await r.json()) as any;
    expect(inbox).toBe("johnny@asi.messagebox.live");
    await deliver("johnny@asi.messagebox.live");
    expect(((await (await authed(token, "/api/inboxes/johnny@asi.messagebox.live/messages")).json()) as any).messages).toHaveLength(1);
  });
  it("the setup page's flow: GET the message, sign exactly it, claim; then a new token the same way", async () => {
    owners.set("johnny.asi", PAYER.address.toLowerCase());
    const lower = PAYER.address.toLowerCase(); // browser wallets report lowercase addresses
    const m = (await (await call(`/api/asi/message?name=johnny.asi&wallet=${lower}`)).json()) as any;
    expect(m.inbox).toBe("johnny@asi.messagebox.live");
    expect(m.ready).toBe(false);
    const r = await call("/api/asi", { method: "POST", body: JSON.stringify({ name: m.name, wallet: m.wallet, time: m.time, signature: await sign(PAYER, m.message) }) });
    expect(r.status).toBe(201);
    expect(((await (await call(`/api/asi/message?name=johnny.asi&wallet=${lower}`)).json()) as any).ready).toBe(true);
    const t = (await (await call(`/api/token/message?wallet=${lower}`)).json()) as any;
    const n = await call("/api/token", { method: "POST", body: JSON.stringify({ wallet: t.wallet, time: t.time, signature: await sign(PAYER, t.message) }) });
    const { token } = (await n.json()) as any;
    const list = (await (await authed(token, "/api/inboxes")).json()) as any;
    expect(list.inboxes.map((i: any) => i.address)).toEqual(["johnny@asi.messagebox.live"]);
  });
  it("the message endpoint refuses before anyone signs: another owner, no such name, a subname, a bad wallet", async () => {
    owners.set("johnny.asi", OTHER.address.toLowerCase());
    expect((await call(`/api/asi/message?name=johnny.asi&wallet=${PAYER.address}`)).status).toBe(403);
    expect((await call(`/api/asi/message?name=nobody.asi&wallet=${PAYER.address}`)).status).toBe(404);
    expect((await call(`/api/asi/message?name=a.johnny.asi&wallet=${PAYER.address}`)).status).toBe(400);
    expect((await call("/api/asi/message?name=johnny.asi&wallet=0x123")).status).toBe(400);
    expect((await call("/api/token/message?wallet=nope")).status).toBe(400);
  });
  it("refuses another wallet, an unregistered name, and a chain it can't read", async () => {
    owners.set("johnny.asi", OTHER.address.toLowerCase());
    expect((await claim()).status).toBe(403);
    expect((await claim(PAYER, "nobody.asi")).status).toBe(404);
    chainDown = true;
    expect((await claim(OTHER)).status).toBe(503);
  });
  it("a sold name closes the inbox and deletes its mail; the new owner starts empty", async () => {
    owners.set("johnny.asi", PAYER.address.toLowerCase());
    const { token } = (await (await claim()).json()) as any;
    await deliver("johnny@asi.messagebox.live");
    owners.set("johnny.asi", OTHER.address.toLowerCase());
    chainDown = true;
    vi.useFakeTimers({ now: Date.now() + 2 * 86400_000 });
    await tidy(env); // a failed read changes nothing
    expect(env.MAIL.objects.size).toBe(1);
    chainDown = false;
    await tidy(env);
    expect(env.MAIL.objects.size).toBe(0);
    expect((await deliver("johnny@asi.messagebox.live")).rejected).toMatch(/No such mailbox/);
    expect((await authed(token, "/api/inboxes/johnny@asi.messagebox.live/messages")).status).toBe(404);
    vi.useRealTimers();
    const r = await claim(OTHER);
    expect(r.status).toBe(201);
    const fresh = (await r.json()) as any;
    expect(((await (await authed(fresh.token, "/api/inboxes/johnny@asi.messagebox.live/messages")).json()) as any).messages).toHaveLength(0);
  });
});

// ---------------------------------------------------------------- time passing

describe("MCP", () => {
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await call("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const j = (await r.json()) as any;
    return { isError: !!j.result?.isError, data: JSON.parse(j.result.content[0].text) };
  };
  it("lists its tools", async () => {
    const r = await call("/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    const names = ((await r.json()) as any).result.tools.map((t: any) => t.name);
    expect(names).toEqual(expect.arrayContaining(["check_address", "buy_inbox", "claim_asi_inbox", "list_messages", "read_message"]));
  });
  it("buy_inbox without a payment quotes x402 and MPP and charges nothing", async () => {
    const { isError, data } = await tool("buy_inbox", { tier: "inbox", address: "scout" });
    expect(isError).toBe(false);
    expect(data.payment.price_usd).toBe("5.00");
    expect(data.payment.x402.accepts.length).toBeGreaterThan(0);
    expect(data.payment.mpp_challenge).toMatch(/^Payment /);
    expect((await tool("check_address", { address: "scout" })).data.available).toBe(true);
  });
  it("claims a .asi inbox in two calls, then reads its mail; a bad token is an error", async () => {
    owners.set("johnny.asi", PAYER.address.toLowerCase());
    const first = await tool("claim_asi_inbox", { name: "johnny.asi", wallet: PAYER.address.toLowerCase() });
    expect(first.data.inbox).toBe("johnny@asi.messagebox.live");
    const second = await tool("claim_asi_inbox", { name: "johnny.asi", wallet: first.data.wallet, time: first.data.time, signature: await sign(PAYER, first.data.message) });
    expect(second.isError).toBe(false);
    await deliver("johnny@asi.messagebox.live");
    const list = await tool("list_messages", { token: second.data.token, inbox: "johnny@asi.messagebox.live" });
    expect(list.data.messages).toHaveLength(1);
    const msg = await tool("read_message", { token: second.data.token, inbox: "johnny@asi.messagebox.live", id: list.data.messages[0].id });
    expect(msg.data.text).toBeTruthy();
    expect((await tool("list_inboxes", { token: "mb_" + "x".repeat(40) })).isError).toBe(true);
  });
});

describe("expiry and cleanup", () => {
  it("deletes messages after 30 days", async () => {
    await bought();
    await deliver("johnny@messagebox.live");
    vi.useFakeTimers({ now: Date.now() + (LIMITS.keepDays + 1) * 86400_000 });
    await tidy(env);
    expect(env.MAIL.objects.size).toBe(0);
    expect(env.DB.raw.prepare("SELECT bytes FROM inboxes").get().bytes).toBe(0);
  });
  it("keeps receiving through the grace period, then closes; renewing reopens it for the same owner", async () => {
    const r = await bought();
    vi.useFakeTimers({ now: Date.now() + (YEAR_S + GRACE_S / 2) * 1000 });
    expect((await deliver("johnny@messagebox.live")).rejected).toBeNull();
    vi.setSystemTime(Date.now() + GRACE_S * 1000);
    await tidy(env);
    expect((await deliver("johnny@messagebox.live")).rejected).toMatch(/No such mailbox/);
    expect(env.MAIL.objects.size).toBe(0);
    expect((await buy("tier=inbox&address=johnny", 500, OTHER.address)).status).toBe(409);
    const renewed = await call(`/api/plans/${r.plan.id}/renew`, { method: "POST", headers: { "PAYMENT-SIGNATURE": proof(500) } });
    expect(renewed.status).toBe(200);
    expect((await deliver("johnny@messagebox.live")).rejected).toBeNull();
  });
  it("renewing extends from the old end date", async () => {
    const r = await bought();
    const before = env.DB.raw.prepare("SELECT expires_at FROM plans").get().expires_at;
    expect((await call(`/api/plans/${r.plan.id}/renew`, { method: "POST", headers: { "PAYMENT-SIGNATURE": proof(500) } })).status).toBe(200);
    expect(env.DB.raw.prepare("SELECT expires_at FROM plans").get().expires_at).toBe(before + YEAR_S);
  });
});

describe("GET /api", () => {
  it("answers agents with JSON and browsers with the reference page", async () => {
    const data = await call("/api");
    expect(data.headers.get("content-type")).toContain("application/json");
    expect(data.headers.get("vary")).toBe("Accept");
    const about = (await data.json()) as { endpoints: Record<string, string> };
    expect(Object.keys(about.endpoints)).toContain("POST /api/buy/{tier}");

    const page = await call("/api", { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await page.text();
    expect(html).toContain("POST /api/buy/inbox");
    expect(html).toContain("/api/buy/{tier}");
    expect(html).not.toContain("<script");

    const forced = await call("/api?format=json", { headers: { Accept: "text/html" } });
    expect(forced.headers.get("content-type")).toContain("application/json");
  });
});
