// The .asi setup page: connect a wallet with Reown AppKit, sign one message, get the inbox and its
// API token, and read mail. Mail is shown as plain text only, never as HTML.
// Source of public/asi/app.js: `npm run build:web` bundles it (AppKit included) with esbuild.
import { createAppKit } from "@reown/appkit";
import { mainnet } from "@reown/appkit/networks";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";

/** The one Reown project shared by every site; each domain is allowlisted in the Reown dashboard. */
const PROJECT_ID = "43bdd1b8c477ac4d4a4264a14a8472f8";

(() => {
  const $ = (id) => document.getElementById(id);
  const KEY = "mb-session"; // { token, wallet } for this tab only

  let provider = null, wallet = null, session = null;
  try { session = JSON.parse(sessionStorage.getItem(KEY) || "null"); } catch { session = null; }

  // ---------------------------------------------------------------- API
  async function api(path, opts = {}) {
    const headers = { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) };
    let res;
    try {
      res = await fetch(path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    } catch {
      throw new Error("messagebox.live could not be reached. Check your connection and try again.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `The request failed (${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  const hex = (s) => "0x" + [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

  async function sign(message) {
    try {
      return await provider.request({ method: "personal_sign", params: [hex(message), wallet] });
    } catch (e) {
      if (e && (e.code === 4001 || /reject|denied|cancel/i.test(e.message || ""))) throw new Error("You cancelled the signature. Nothing was created.");
      throw new Error(`Your wallet could not sign: ${e?.message || e}`);
    }
  }

  // ---------------------------------------------------------------- 1. connect (Reown AppKit)
  // AppKit decides the connection; signing goes through its EIP-1193 provider (wagmi's own
  // reconnect can hang on one injected wallet, e.g. Rabby).
  const appkit = createAppKit({
    adapters: [new WagmiAdapter({ projectId: PROJECT_ID, networks: [mainnet] })],
    networks: [mainnet],
    projectId: PROJECT_ID,
    metadata: { name: "messagebox.live", description: "Email inboxes for AI agents and .asi names", url: "https://messagebox.live", icons: ["https://messagebox.live/icon-512.png"] },
    features: { analytics: false },
    themeMode: "light",
    themeVariables: { "--w3m-accent": "#1f3bff", "--w3m-border-radius-master": "0px", "--w3m-font-family": "Inter, system-ui, sans-serif" },
  });
  const walletsEl = $("wallets");
  const connectBtn = Object.assign(document.createElement("button"), { type: "button", className: "btn solid wide", textContent: "Connect wallet" });
  connectBtn.addEventListener("click", () => appkit.open());
  walletsEl.replaceChildren(connectBtn);

  appkit.subscribeProviders((p) => { provider = p?.eip155 ?? null; });
  appkit.subscribeAccount((acc) => {
    const next = acc?.isConnected && acc.address ? acc.address : null;
    if (next === wallet) return;
    wallet = next;
    provider = appkit.getWalletProvider() ?? provider;
    showConnected();
  });

  function showConnected() {
    const c = $("connected");
    if (!wallet) { c.hidden = true; walletsEl.hidden = false; enableClaim(false); return; }
    walletsEl.hidden = true;
    c.hidden = false;
    c.replaceChildren("Connected: ", Object.assign(document.createElement("span"), { className: "mono", textContent: short(wallet) }), " ");
    const change = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Change wallet" });
    change.addEventListener("click", () => appkit.open({ view: "Account" }));
    c.append(change);
    enableClaim(true);
  }

  // ---------------------------------------------------------------- 2. name and sign
  const form = $("stepClaim"), nameEl = $("name"), claimBtn = $("claimBtn"), openBtn = $("openBtn");
  function enableClaim(on) {
    form.setAttribute("aria-disabled", String(!on));
    nameEl.disabled = !on; openBtn.disabled = !on;
    claimBtn.disabled = !on || !label();
  }
  const label = () => nameEl.value.trim().toLowerCase().replace(/\.asi$/, "");
  nameEl.addEventListener("input", () => {
    const l = label();
    $("previewAddr").textContent = `${l || "name"}@asi.messagebox.live`;
    claimBtn.disabled = !wallet || !l;
    hideError();
  });

  function showError(msg) { const e = $("claimError"); e.textContent = msg; e.hidden = false; }
  function hideError() { $("claimError").hidden = true; }
  function busy(btn, on) { btn.classList.toggle("busy", on); btn.disabled = on; }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!wallet || !label()) return;
    hideError(); busy(claimBtn, true);
    try {
      // The server checks ownership first, so nobody signs for a name they don't own.
      const m = await api(`/api/asi/message?name=${encodeURIComponent(label() + ".asi")}&wallet=${wallet}`);
      const signature = await sign(m.message);
      const r = await api("/api/asi", { method: "POST", body: { name: m.name, wallet: m.wallet, time: m.time, signature } });
      start(r.token, m.wallet);
      showDone(r.inbox, r.token, "Your inbox is open");
      loadInboxes(r.inbox);
    } catch (e) {
      showError(e.message);
    } finally {
      busy(claimBtn, false);
    }
  });

  openBtn.addEventListener("click", async () => {
    if (!wallet) return;
    hideError(); openBtn.disabled = true;
    try {
      const m = await api(`/api/token/message?wallet=${wallet}`);
      const signature = await sign(m.message);
      const r = await api("/api/token", { method: "POST", body: { wallet: m.wallet, time: m.time, signature } });
      start(r.token, m.wallet);
      const n = await loadInboxes();
      if (!n) showError("This wallet has no open inbox yet. Enter your name above and choose Sign and open inbox.");
      else showDone(null, r.token, "Signed in");
    } catch (e) {
      showError(e.message);
    } finally {
      openBtn.disabled = false;
    }
  });

  function start(token, w) {
    session = { token, wallet: w };
    sessionStorage.setItem(KEY, JSON.stringify(session));
    $("signOut").hidden = false;
  }

  // ---------------------------------------------------------------- 3. token
  function showDone(inbox, token, title) {
    $("doneTitle").textContent = title;
    $("doneAddr").textContent = inbox || "";
    $("doneAddr").hidden = !inbox;
    $("tokenValue").textContent = token;
    $("stepDone").hidden = false;
    $("stepDone").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  }
  $("copyToken").addEventListener("click", async (e) => {
    try {
      await navigator.clipboard.writeText($("tokenValue").textContent);
      e.target.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren($("tokenValue"));
      e.target.textContent = "Press Cmd+C";
    }
    setTimeout(() => (e.target.textContent = "Copy"), 2000);
  });

  $("signOut").addEventListener("click", () => {
    sessionStorage.removeItem(KEY);
    location.reload();
  });

  // ---------------------------------------------------------------- reader
  const pick = $("inboxPick"), list = $("list"), msgEl = $("message");
  let current = null;

  async function loadInboxes(prefer) {
    let r;
    try {
      r = await api("/api/inboxes", { token: session.token });
    } catch (e) {
      if (e.status === 401) { sessionStorage.removeItem(KEY); session = null; $("signOut").hidden = true; return 0; }
      throw e;
    }
    const open = r.inboxes.filter((i) => i.status === "active");
    if (!open.length) return 0;
    pick.replaceChildren(...open.map((i) => new Option(i.address, i.address)));
    pick.hidden = open.length < 2;
    current = open.find((i) => i.address === prefer)?.address || open[0].address;
    pick.value = current;
    $("reader").hidden = false;
    await loadMessages();
    return open.length;
  }
  pick.addEventListener("change", () => { current = pick.value; loadMessages(); });
  $("refresh").addEventListener("click", () => loadMessages());

  const when = (iso) => {
    const d = new Date(iso);
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  };

  async function loadMessages() {
    $("readerTitle").textContent = current;
    busy($("refresh"), true);
    try {
      const all = [];
      let after = "";
      for (let i = 0; i < 5; i++) {
        const r = await api(`/api/inboxes/${encodeURIComponent(current)}/messages?limit=100${after ? `&after=${after}` : ""}`, { token: session.token });
        all.push(...r.messages);
        if (!r.more) break;
        after = r.next_after;
      }
      all.reverse(); // newest first
      list.replaceChildren();
      if (!all.length) {
        list.append(Object.assign(document.createElement("li"), { className: "empty-list", textContent: `No mail yet. Send a test to ${current} and choose Refresh.` }));
      }
      for (const m of all) {
        const li = document.createElement("li");
        const b = document.createElement("button");
        b.type = "button";
        b.append(
          Object.assign(document.createElement("span"), { className: "from", textContent: m.from || "(unknown sender)" }),
          Object.assign(document.createElement("span"), { className: "subj", textContent: m.subject || "(no subject)" }),
          Object.assign(document.createElement("span"), { className: "when", textContent: when(m.received_at) }),
        );
        b.addEventListener("click", () => {
          list.querySelectorAll("button").forEach((x) => x.removeAttribute("aria-current"));
          b.setAttribute("aria-current", "true");
          openMessage(m.id);
        });
        li.append(b);
        list.append(li);
      }
    } catch (e) {
      list.replaceChildren(Object.assign(document.createElement("li"), { className: "empty-list", textContent: e.message }));
    } finally {
      busy($("refresh"), false);
    }
  }

  async function openMessage(id) {
    msgEl.replaceChildren(Object.assign(document.createElement("p"), { className: "empty", textContent: "Opening…" }));
    try {
      const m = await api(`/api/inboxes/${encodeURIComponent(current)}/messages/${id}`, { token: session.token });
      const h = Object.assign(document.createElement("h3"), { textContent: m.subject || "(no subject)" });
      const meta = Object.assign(document.createElement("p"), { className: "meta", textContent: `From ${m.from}\n${when(m.received_at)}` });
      // Plain text only. An HTML-only message is shown as its text, with tags stripped by the browser's parser.
      let text = m.text;
      if (!text && m.html) text = new DOMParser().parseFromString(m.html, "text/html").body.textContent;
      const body = Object.assign(document.createElement("pre"), { textContent: (text || "(This message has no text.)").trim() });
      msgEl.replaceChildren(h, meta, body);
      if (m.attachments?.length) {
        const atts = Object.assign(document.createElement("div"), { className: "atts" });
        for (const a of m.attachments) {
          const btn = Object.assign(document.createElement("button"), { type: "button", className: "btn small", textContent: `Download ${a.filename || `attachment ${a.n + 1}`}` });
          btn.addEventListener("click", () => download(id, a));
          atts.append(btn);
        }
        msgEl.append(atts);
      }
    } catch (e) {
      msgEl.replaceChildren(Object.assign(document.createElement("p"), { className: "error", textContent: e.message }));
    }
  }

  async function download(id, a) {
    const res = await fetch(`/api/inboxes/${encodeURIComponent(current)}/messages/${id}/attachments/${a.n}`, { headers: { Authorization: `Bearer ${session.token}` } });
    if (!res.ok) return;
    const url = URL.createObjectURL(await res.blob());
    const link = Object.assign(document.createElement("a"), { href: url, download: a.filename || `attachment-${a.n + 1}` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // A reload in the same tab keeps the session.
  if (session?.token) {
    $("signOut").hidden = false;
    loadInboxes().catch(() => {});
  }
})();
