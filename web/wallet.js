// Shared by the wallet pages (/asi/ and /remote/): Reown AppKit, signing, and calls to our API.
import { createAppKit } from "@reown/appkit";
import { mainnet } from "@reown/appkit/networks";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";

/** The one Reown project shared by every site; each domain is allowlisted in the Reown dashboard. */
const PROJECT_ID = "43bdd1b8c477ac4d4a4264a14a8472f8";

export async function api(path, opts = {}) {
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
export const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The connect step: a button in `walletsEl`, then the address in `connectedEl`. */
export function connectStep({ walletsEl, connectedEl, onChange }) {
  let provider = null, wallet = null;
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
  const connectBtn = Object.assign(document.createElement("button"), { type: "button", className: "btn solid wide", textContent: "Connect wallet" });
  connectBtn.addEventListener("click", () => appkit.open());
  walletsEl.replaceChildren(connectBtn);

  appkit.subscribeProviders((p) => { provider = p?.eip155 ?? null; });
  appkit.subscribeAccount((acc) => {
    const next = acc?.isConnected && acc.address ? acc.address : null;
    if (next === wallet) return;
    wallet = next;
    provider = appkit.getWalletProvider() ?? provider;
    walletsEl.hidden = !!wallet;
    connectedEl.hidden = !wallet;
    if (wallet) {
      const change = Object.assign(document.createElement("button"), { type: "button", className: "link", textContent: "Change wallet" });
      change.addEventListener("click", () => appkit.open({ view: "Account" }));
      connectedEl.replaceChildren("Connected: ", Object.assign(document.createElement("span"), { className: "mono", textContent: short(wallet) }), " ", change);
    }
    onChange(wallet);
  });

  return {
    async sign(message) {
      try {
        return await provider.request({ method: "personal_sign", params: [hex(message), wallet] });
      } catch (e) {
        if (e && (e.code === 4001 || /reject|denied|cancel/i.test(e.message || ""))) throw new Error("You cancelled the signature. Nothing changed.");
        throw new Error(`Your wallet could not sign: ${e?.message || e}`);
      }
    },
  };
}

export function busy(btn, on) { btn.classList.toggle("busy", on); btn.disabled = on; }
export const calm = () => (matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth");
/** Copies the text of `source` when `btn` is pressed. */
export function copyButton(btn, source) {
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(source.textContent);
      btn.textContent = "Copied";
    } catch {
      getSelection().selectAllChildren(source);
      btn.textContent = "Press Cmd+C";
    }
    setTimeout(() => (btn.textContent = "Copy"), 2000);
  });
}
