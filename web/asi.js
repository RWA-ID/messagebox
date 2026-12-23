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
  let namesFor = null; // the wallet whose .asi names the picker shows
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
    if (!wallet) { c.hidden = true; walletsEl.hidden = false; enableClaim(false); namesFor = null; return; }
    walletsEl.hidden = true;
    c.hidden = false;
    c.replaceChildren("Connected: ", Object.assign(document.createElement("span"), { className: "mono", textContent: short(wallet) }), " ");
    const change = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Change wallet" });
    change.addEventListener("click", () => appkit.open({ view: "Account" }));
    c.append(change);
    enableClaim(true);
    loadNames();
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
    scheduleCheck();
  });

  // ---------------------------------------------------------------- the picker (a themed dropdown)
  /** A button that opens a list of options. Keyboard: arrows, Home/End, Enter or Space, Escape. */
  function makePicker(root, { label, onChange }) {
    const id = root.id;
    const btn = Object.assign(document.createElement("button"), { type: "button", className: "picker-btn" });
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-label", label);
    const text = document.createElement("span");
    const chev = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    chev.setAttribute("viewBox", "0 0 16 16"); chev.setAttribute("aria-hidden", "true");
    chev.innerHTML = '<path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>';
    btn.append(text, chev);
    const ul = Object.assign(document.createElement("ul"), { className: "picker-list", id: `${id}-list` });
    ul.setAttribute("role", "listbox"); ul.tabIndex = -1; ul.hidden = true;
    btn.setAttribute("aria-controls", ul.id);
    root.replaceChildren(btn, ul);
    let items = [], value = null, active = -1;

    const render = () => {
      const cur = items.find((i) => i.value === value);
      text.textContent = cur ? cur.label : label;
      ul.querySelectorAll("li").forEach((li, n) => {
        li.setAttribute("aria-selected", String(items[n].value === value));
        li.classList.toggle("active", n === active);
      });
    };
    const close = (focus) => { ul.hidden = true; btn.setAttribute("aria-expanded", "false"); root.classList.remove("open"); if (focus) btn.focus(); };
    const open = () => {
      if (!items.length) return;
      ul.hidden = false; btn.setAttribute("aria-expanded", "true"); root.classList.add("open");
      active = Math.max(0, items.findIndex((i) => i.value === value));
      render(); ul.focus();
      ul.children[active]?.scrollIntoView({ block: "nearest" });
    };
    const choose = (n) => { const it = items[n]; if (!it) return; value = it.value; render(); close(true); onChange(it.value); };

    btn.addEventListener("click", () => (ul.hidden ? open() : close()));
    btn.addEventListener("keydown", (e) => { if (["ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); open(); } });
    ul.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") active = Math.min(items.length - 1, active + 1);
      else if (e.key === "ArrowUp") active = Math.max(0, active - 1);
      else if (e.key === "Home") active = 0;
      else if (e.key === "End") active = items.length - 1;
      else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); return choose(active); }
      else if (e.key === "Escape" || e.key === "Tab") return close(e.key === "Escape");
      else return;
      e.preventDefault(); render(); ul.children[active]?.scrollIntoView({ block: "nearest" });
    });
    document.addEventListener("pointerdown", (e) => { if (!root.contains(e.target)) close(false); });

    return {
      set(list, selected) {
        items = list; value = selected ?? list[0]?.value ?? null;
        ul.replaceChildren(...list.map((it, n) => {
          const li = document.createElement("li");
          li.setAttribute("role", "option"); li.id = `${id}-opt-${n}`;
          li.textContent = it.label;
          if (it.note) li.append(Object.assign(document.createElement("small"), { textContent: it.note }));
          li.addEventListener("click", () => choose(n));
          li.addEventListener("pointermove", () => { active = n; render(); });
          return li;
        }));
        render();
      },
      get value() { return value; },
    };
  }

  // ---------------------------------------------------------------- the wallet's .asi names
  // The same index asinames.xyz uses: the asi-names MCP's list_names (the browser's RPC can't scan old logs).
  const TYPE_OTHER = "__other__";
  const namePicker = makePicker($("namePicker"), {
    label: "Choose a name",
    onChange: (v) => {
      const other = v === TYPE_OTHER;
      $("nameField").hidden = !other;
      nameEl.value = other ? "" : v.replace(/\.asi$/, "");
      nameEl.dispatchEvent(new Event("input"));
      if (other) nameEl.focus();
    },
  });
  async function loadNames() {
    if (!wallet || namesFor === wallet) return;
    namesFor = wallet;
    const hint = $("namesHint");
    hint.hidden = false; hint.textContent = "Looking up the .asi names in this wallet…";
    let names = [];
    try {
      const res = await fetch("https://mcp.asinames.xyz/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_names", arguments: { address: wallet } } }),
      });
      const body = await res.json();
      const data = JSON.parse(body.result?.content?.[0]?.text ?? "{}");
      if (body.result?.isError || !Array.isArray(data.names)) throw new Error(data.error || "no list");
      // Only names directly under .asi with email-safe labels have an inbox.
      names = data.names.map((n) => n.name).filter((n) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.asi$/.test(n)).sort();
    } catch {
      if (namesFor !== wallet) return;
      hint.textContent = "Couldn't list this wallet's names just now. Type your name instead.";
      $("namePicker").hidden = true; $("nameField").hidden = false;
      return;
    }
    if (namesFor !== wallet) return; // the wallet changed meanwhile
    if (!names.length) {
      hint.textContent = "No .asi names found in this wallet. If yours is newly registered, type it below.";
      $("namePicker").hidden = true; $("nameField").hidden = false;
      return;
    }
    hint.hidden = true;
    $("namePicker").hidden = false;
    namePicker.set([...names.map((n) => ({ value: n, label: n })), { value: TYPE_OTHER, label: "Type another name…" }], names[0]);
    $("nameField").hidden = true;
    nameEl.value = names[0].replace(/\.asi$/, "");
    nameEl.dispatchEvent(new Event("input"));
  }

  function showError(msg) { const e = $("claimError"); e.textContent = msg; e.hidden = false; }
  function hideError() { $("claimError").hidden = true; }
  function busy(btn, on) { btn.classList.toggle("busy", on); btn.disabled = on; }

  // ---------------------------------------------------------------- is this name's inbox already open?
  // Asked as each name is chosen (and after typing pauses), before anyone signs. The same request
  // also catches "owned by another wallet" early.
  let checkTimer = null, checkSeq = 0, readyInbox = null;
  function showReady(inbox) {
    readyInbox = inbox;
    const on = !!inbox;
    $("readyCard").hidden = !on;
    claimBtn.hidden = on;
    $("preview").hidden = on;
    if (on) $("readyAddr").textContent = inbox;
  }
  function scheduleCheck() {
    clearTimeout(checkTimer);
    showReady(null);
    const l = label();
    if (!wallet || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l)) return;
    checkTimer = setTimeout(() => checkName(l), $("nameField").hidden ? 0 : 650);
  }
  async function checkName(l) {
    const seq = ++checkSeq;
    try {
      const m = await api(`/api/asi/message?name=${encodeURIComponent(l + ".asi")}&wallet=${wallet}`);
      if (seq !== checkSeq || l !== label()) return;
      showReady(m.ready ? m.inbox : null);
    } catch (e) {
      if (seq !== checkSeq || l !== label()) return;
      if (e.status === 403 || e.status === 404) showError(e.message); // not this wallet's name: say so before signing
    }
  }

  $("readyOpen").addEventListener("click", async () => {
    if (!wallet || !readyInbox) return;
    hideError();
    const btn = $("readyOpen");
    busy(btn, true);
    try {
      // Signed in already during this visit, with this wallet: no new signature needed.
      if (!(session?.token && session.wallet?.toLowerCase() === wallet.toLowerCase() && (await loadInboxes(readyInbox)))) {
        await signIn(readyInbox);
      }
      $("reader").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    } catch (e) {
      showError(e.message);
    } finally {
      busy(btn, false);
    }
  });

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
      showReady(r.inbox);
      loadInboxes(r.inbox);
    } catch (e) {
      showError(e.message);
    } finally {
      busy(claimBtn, false);
    }
  });

  /** A new token with one signature, then the wallet's inboxes (`prefer` first). */
  async function signIn(prefer) {
    const m = await api(`/api/token/message?wallet=${wallet}`);
    const signature = await sign(m.message);
    const r = await api("/api/token", { method: "POST", body: { wallet: m.wallet, time: m.time, signature } });
    start(r.token, m.wallet);
    const n = await loadInboxes(prefer);
    if (!n) throw new Error("This wallet has no open inbox yet. Choose your name above and Sign and open inbox.");
    showDone(null, r.token, "Signed in");
  }

  openBtn.addEventListener("click", async () => {
    if (!wallet) return;
    hideError(); openBtn.disabled = true;
    try {
      await signIn();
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
  const list = $("list"), msgEl = $("message");
  const inboxPicker = makePicker($("inboxPicker"), { label: "Choose an inbox", onChange: (v) => { current = v; loadMessages(); } });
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
    current = open.find((i) => i.address === prefer)?.address || open[0].address;
    inboxPicker.set(open.map((i) => ({ value: i.address, label: i.address })), current);
    $("inboxPicker").hidden = open.length < 2;
    $("reader").hidden = false;
    await loadMessages();
    return open.length;
  }
  $("refresh").addEventListener("click", () => loadMessages());

  const when = (iso) => {
    const d = new Date(iso);
    return d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  };
  const shortWhen = (iso) => {
    const d = new Date(iso);
    return d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
      : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
  /** "Ana Diaz <ana@x.com>" → { name: "Ana Diaz", email: "ana@x.com" } */
  const sender = (from) => {
    const m = (from || "").match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    return m && m[1] ? { name: m[1], email: m[2] } : { name: from || "(unknown sender)", email: "" };
  };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const grid = document.querySelector(".reader-grid");
  const ENVELOPE = '<svg viewBox="0 0 64 46" aria-hidden="true"><rect x="2.5" y="2.5" width="59" height="41" fill="none" stroke="currentColor" stroke-width="3"/><path d="M4 5l28 21L60 5" fill="none" stroke="currentColor" stroke-width="3"/></svg>';
  function emptyPane(text) {
    const d = el("div", "empty"); d.innerHTML = ENVELOPE; d.append(el("span", null, text));
    msgEl.replaceChildren(d);
    grid.classList.remove("reading");
  }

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
      emptyPane(all.length ? "Choose a message to read it." : "Your mail will show here.");
      if (!all.length) {
        list.append(Object.assign(document.createElement("li"), { className: "empty-list", textContent: `No mail yet. Send a test to ${current} and choose Refresh.` }));
      }
      for (const m of all) {
        const li = document.createElement("li");
        const b = document.createElement("button");
        b.type = "button";
        const row1 = el("span", "row1");
        row1.append(el("span", "from", sender(m.from).name), el("span", "when", shortWhen(m.received_at)));
        b.append(row1, el("span", "subj", m.withheld ? "Withheld: open for details" : `${m.trust === "owner" ? "[Instruction] " : m.risk === "suspicious" ? "[Suspicious] " : ""}${m.subject || "(no subject)"}`));
        if (m.snippet) b.append(el("span", "snip", m.snippet));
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

  async function openMessage(id, reveal = false) {
    grid.classList.add("reading");
    msgEl.replaceChildren(el("p", "empty", "Opening…"));
    try {
      const m = await api(`/api/inboxes/${encodeURIComponent(current)}/messages/${id}${reveal ? "?reveal=true" : ""}`, { token: session.token });
      const head = el("header", "msg-head");
      const back = el("button", "back", "BACK TO INBOX"); back.type = "button";
      back.addEventListener("click", () => {
        list.querySelectorAll("button").forEach((x) => x.removeAttribute("aria-current"));
        emptyPane("Choose a message to read it.");
      });
      const s = sender(m.from);
      const from = el("p", "msg-from");
      const who = el("span"); who.append(el("b", null, s.name));
      if (s.email) who.append(el("span", "addr", ` <${s.email}>`));
      const t = el("time", null, when(m.received_at)); t.dateTime = m.received_at;
      from.append(who, t);
      head.append(back, el("h3", null, m.subject || "(no subject)"), from);
      // Plain text only. An HTML-only message is shown as its text, with tags stripped by the browser's parser.
      let text = m.withheld ? "This message looks dangerous, so its text and files are held back, from your agent too." : m.command ? [m.command.instructions, m.quoted_untrusted].filter(Boolean).join("\n\n") : m.text;
      if (!text && m.html) text = new DOMParser().parseFromString(m.html, "text/html").body.textContent;
      const body = el("div", "msg-body");
      if (m.reasons?.length) body.append(el("p", "error", [...new Set(m.reasons.map((r) => r.detail))].join(" ")));
      body.append(el("pre", null, (text || "(This message has no text.)").trim()));
      msgEl.replaceChildren(head, body);
      if (m.withheld) {
        const show = Object.assign(document.createElement("button"), { type: "button", className: "btn small", textContent: "Show it anyway" });
        show.addEventListener("click", () => openMessage(id, true));
        body.append(show);
      } else if (m.attachments?.length) {
        const atts = Object.assign(document.createElement("div"), { className: "atts" });
        for (const a of m.attachments) {
          const btn = Object.assign(document.createElement("button"), { type: "button", className: "btn small", textContent: `Download ${a.filename || `attachment ${a.n + 1}`}` });
          btn.addEventListener("click", () => download(id, a, reveal));
          atts.append(btn);
        }
        body.append(atts);
      }
    } catch (e) {
      msgEl.replaceChildren(Object.assign(document.createElement("p"), { className: "error", textContent: e.message }));
    }
  }

  async function download(id, a, reveal) {
    const res = await fetch(`/api/inboxes/${encodeURIComponent(current)}/messages/${id}/attachments/${a.n}${reveal ? "?reveal=true" : ""}`, { headers: { Authorization: `Bearer ${session.token}` } });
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
