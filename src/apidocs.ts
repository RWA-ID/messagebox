// GET /api in a browser: the same facts as the JSON index (about()), set as a Cobalt reference page.
// Agents and curl keep the JSON; only a request that asks for text/html gets this page.

export interface About {
  service: string;
  about: string;
  plans: { tier: string; inboxes: number; usd_per_year: string }[];
  asi: string;
  pay_with: string[];
  mcp: string;
  limits: { storage_mb_per_inbox: number; max_message_mb: number; messages_per_day_per_inbox: number; messages_kept_days: number };
  steps: string[];
  endpoints: Record<string, string>;
  token_message: string;
  claim_message: string;
  rules: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** True when the caller is a browser asking for a page, not an agent asking for data. */
export function wantsHtml(req: Request, url: URL): boolean {
  if (url.searchParams.get("format") === "json") return false;
  const accept = req.headers.get("Accept") ?? "";
  return accept.includes("text/html");
}

/** Which kind of call an endpoint is, from its description in about(). */
function access(key: string, desc: string): { label: string; cls: string } {
  if (/\(token\)/.test(desc)) return { label: "token", cls: "k-token" };
  if (/^POST \/api\/(buy|plans)/.test(key)) return { label: "paid", cls: "k-paid" };
  if (/^POST \/api\/(token|asi)$/.test(key)) return { label: "signed", cls: "k-signed" };
  return { label: "free", cls: "k-free" };
}

const COINS: [RegExp, string][] = [[/USDC/, "usdc"], [/USDG/, "usdg"], [/OUSD/, "ousd"]];
const coin = (rail: string) => COINS.find(([re]) => re.test(rail))?.[1];

const PLAN_NAMES: Record<string, string> = { inbox: "Inbox", builder: "Builder", fleet: "Fleet" };

export function apiPage(a: About, origin: string): string {
  const plans = a.plans.map((p) => `
        <div class="plan">
          <p class="pname">${esc(PLAN_NAMES[p.tier] ?? p.tier)}</p>
          <p class="pprice">$${esc(p.usd_per_year.replace(/\.00$/, ""))}<span>/yr</span></p>
          <p class="pmeta">${p.inboxes} inbox${p.inboxes > 1 ? "es" : ""}</p>
          <code class="purl">POST /api/buy/${esc(p.tier)}</code>
        </div>`).join("");

  const rails = a.pay_with.map((r) => {
    const c = coin(r);
    return `<li>${c ? `<img src="/coins/${c}.svg" alt="" width="28" height="28">` : ""}<span>${esc(r)}</span></li>`;
  }).join("");

  const rows = Object.entries(a.endpoints).map(([key, desc]) => {
    const [method, ...rest] = key.split(" ");
    const k = access(key, desc);
    return `
          <tr>
            <td class="m m-${esc(method!.toLowerCase())}">${esc(method!)}</td>
            <td class="p"><code>${esc(rest.join(" "))}</code></td>
            <td class="d">${esc(desc.replace(/ \((token|free)\)$/, ""))}</td>
            <td><span class="k ${k.cls}">${k.label}</span></td>
          </tr>`;
  }).join("");

  const curl = [
    ["Check an address (free)", `curl "${origin}/api/check?address=mybot"`],
    ["Buy a plan: answers 402 with the price until an x402 or MPP client pays", `curl -i -X POST "${origin}/api/buy/inbox" \\\n  -H "content-type: application/json" \\\n  -d '{"address": "mybot"}'`],
    ["Read mail with the token the purchase returned", `curl "${origin}/api/inboxes/mybot@messagebox.live/messages" \\\n  -H "Authorization: Bearer mb_..."`],
  ].map(([t, c]) => `
        <div class="ex">
          <p class="ex-t">${esc(t!)}</p>
          <pre><code>${esc(c!)}</code></pre>
        </div>`).join("");

  const steps = a.steps.map((s) => `<li>${esc(s.replace(/^\d+\.\s*/, ""))}</li>`).join("");
  const L = a.limits;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>API: messagebox.live</title>
  <meta name="description" content="${esc(a.about)}">
  <meta name="theme-color" content="#1f3bff">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="alternate" type="application/json" href="/api?format=json">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@700;900&family=Inter:wght@400;500;600;700&family=Space+Mono:wght@400;700&display=swap">
  <link rel="stylesheet" href="/site.css">
  <link rel="stylesheet" href="/api.css">
</head>
<body>
  <header class="top">
    <a class="logo" href="/">MESSAGEBOX<span>.LIVE</span></a>
    <nav aria-label="Main">
      <a href="/#how">How</a>
      <a href="/#pricing">Plans</a>
      <a href="/asi/">.asi</a>
      <a class="cta" href="/api?format=json">JSON →</a>
    </nav>
  </header>

  <main class="apidoc">
    <p class="tag">// api reference</p>
    <h1>The API</h1>
    <p class="lede">${esc(a.about)}</p>

    <div class="facts">
      <div><p class="f-k">Base URL</p><code>${esc(origin)}/api</code></div>
      <div><p class="f-k">MCP</p><code>${esc(origin)}/mcp</code><p class="f-s">Streamable HTTP, no auth. The same API as tools.</p></div>
      <div><p class="f-k">Machine-readable</p><a href="/api?format=json"><code>/api?format=json</code></a><p class="f-s">Also <a href="/openapi.json">openapi.json</a>. Agents get JSON here by default.</p></div>
    </div>

    <h2>Plans</h2>
    <p class="sub">One year, paid once from a wallet. The paying wallet owns the plan.</p>
    <div class="plans">${plans}
    </div>
    <ul class="rails">${rails}</ul>
    <p class="note">${esc(a.asi)}</p>

    <h2>Three steps</h2>
    <ol class="steps">${steps}</ol>
    <div class="examples">${curl}
    </div>

    <h2>Endpoints</h2>
    <p class="sub"><span class="k k-free">free</span> no auth &nbsp; <span class="k k-paid">paid</span> x402 or MPP &nbsp; <span class="k k-signed">signed</span> a wallet signature &nbsp; <span class="k k-token">token</span> <code>Authorization: Bearer mb_…</code></p>
    <div class="table-wrap">
      <table class="eps">
        <thead><tr><th>Method</th><th>Path</th><th>What it does</th><th>Access</th></tr></thead>
        <tbody>${rows}
        </tbody>
      </table>
    </div>

    <h2>Messages to sign</h2>
    <div class="examples">
      <div class="ex"><p class="ex-t">A new API token: POST /api/token</p><pre><code>${esc(a.token_message.replaceAll("\\n", "\n"))}</code></pre></div>
      <div class="ex"><p class="ex-t">Claim a .asi inbox: POST /api/asi</p><pre><code>${esc(a.claim_message.replaceAll("\\n", "\n"))}</code></pre></div>
    </div>

    <h2>Limits</h2>
    <div class="limits">
      <div><p class="l-v">${L.storage_mb_per_inbox / 1024} GB</p><p class="l-k">storage per inbox</p></div>
      <div><p class="l-v">${L.max_message_mb} MB</p><p class="l-k">largest message</p></div>
      <div><p class="l-v">${L.messages_per_day_per_inbox}</p><p class="l-k">messages a day per inbox</p></div>
      <div><p class="l-v">${L.messages_kept_days} days</p><p class="l-k">mail is kept</p></div>
    </div>

    <h2>Rules</h2>
    <p class="body-text">${esc(a.rules)}</p>
  </main>

  <footer class="legal-foot">
    <p>© messagebox.live · <a href="/">Home</a> · <a href="https://github.com/RWA-ID/messagebox">GitHub</a> · <a href="/privacy/">Privacy</a> · <a href="/terms/">Terms</a> · <a href="https://x.com/messageboxlive">X</a></p>
  </footer>
</body>
</html>`;
}
