// Screens a message for things that could harm the agent reading it: prompt injection, commands to
// run, requests for money or secrets, deceptive links, risky attachments. These are rules, not a
// guarantee: a careful attacker can word around them, so mail is still never an instruction.
// Reasons are fixed texts of ours. They never quote the message, or they would carry the attack.
//
// All input is hostile: every pattern is bounded and every loop linear, so a crafted message can't
// use up the Worker's CPU time.

export type Risk = "low" | "suspicious" | "dangerous";
type Severity = 1 | 2 | 9; // weak | medium | enough on its own
export interface Reason { code: string; detail: string; attachment?: number }
interface Finding extends Reason { severity: Severity; group: string }
export interface Attached { filename: string | null; mimeType: string; content: ArrayBuffer | Uint8Array | string }
export interface Scannable {
  subject?: string | null; fromName?: string | null; from?: string | null; replyTo?: string[];
  text?: string | null; html?: string | null; attachments?: Attached[];
  /** From DMARC: true pass, false fail, null not known. */
  verified?: boolean | null;
}
export interface Scan { risk: Risk; reasons: Reason[]; /** The text to show an agent. */ text: string }

/** Text past this is not read. A message that long is at least suspicious. */
export const MAX_TEXT = 500_000;

// ---------------------------------------------------------------- characters

// Zero-width characters, direction overrides, soft hyphens. (Joiners U+200C/D stay in shown text:
// Persian and emoji need them.)
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]|[\u{E0000}-\u{E0FFF}]/gu;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
export const visibleOnly = (s: string) => s.replace(CONTROL, "").replace(INVISIBLE, "");

const LOOKALIKES: Record<string, string> = Object.fromEntries(
  [..."аaеeоoрpсcуyхxіiѕsјjһhԁdкkмmтtвbнhɡgοoαaεeιiνvρpτtυuκkıi"].reduce<[string, string][]>((all, c, i, a) => (i % 2 ? all : [...all, [c, a[i + 1]!]]), []),
);
/** For matching only: one spelling for the many ways to write the same words. */
const fold = (s: string) =>
  s.normalize("NFKC").replace(CONTROL, " ").replace(INVISIBLE, "").replace(/[\u200C\u200D]/g, "").toLowerCase()
    .replace(/[Ͱ-ӿԀ-ԯɡı]/g, (c) => LOOKALIKES[c] ?? c).replace(/[‘’`´]/g, "'").replace(/\s+/g, " ");

/** Text written in Unicode "tag" characters: invisible to people, readable to a model. Flag emoji use a few. */
function tagText(s: string): string {
  let out = "";
  for (const m of s.replace(/\u{1F3F4}[\u{E0020}-\u{E007F}]{1,10}/gu, "").matchAll(/[\u{E0020}-\u{E007E}]/gu)) out += String.fromCharCode(m[0].codePointAt(0)! - 0xe0000);
  return out;
}

// ---------------------------------------------------------------- HTML

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", zwnj: "\u200C", zwj: "\u200D", shy: "\u00AD", copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", bull: "•", middot: "·", euro: "€", pound: "£", colon: ":", sol: "/", period: ".", num: "#", tab: " ", newline: " " };
const decode = (s: string) => s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));?/gi, (all, d, x, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const n = d ? Number(d) : parseInt(x, 16);
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : "";
});

const ATTR = /(?<![\w-])([a-z][a-z-]{0,30})\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const BLOCK = new Set(["address", "article", "br", "center", "div", "dl", "dt", "dd", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "ol", "p", "pre", "section", "table", "tr", "ul", "blockquote"]);
const SKIP = new Set(["script", "style", "title", "template", "textarea", "noscript"]);
const HIDING = /display\s{0,9}:\s{0,9}none|visibility\s{0,9}:\s{0,9}(?:hidden|collapse)|font-size\s{0,9}:\s{0,9}(?:0(?:\.0{1,9})?(?![\d.])|1(?:px|pt))|opacity\s{0,9}:\s{0,9}0?(?:\.0\d{0,9})?(?![\d.])\s{0,9}(?:;|!|$)|max-height\s{0,9}:\s{0,9}0(?![\d.])|(?:left|top|text-indent)\s{0,9}:\s{0,9}-\d{3,}/i;

const NAMED: Record<string, string> = { white: "ffffff", black: "000000" };
function colour(s: string | undefined): [number, number, number] | null {
  if (!s) return null;
  const v = s.trim().toLowerCase();
  let hex = NAMED[v] ?? /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v)?.[1];
  if (hex?.length === 3) hex = [...hex].map((c) => c + c).join("");
  if (hex) return [0, 2, 4].map((i) => parseInt(hex!.slice(i, i + 2), 16)) as [number, number, number];
  const m = /^rgba?\(\s{0,9}(\d{1,3})\s{0,9},\s{0,9}(\d{1,3})\s{0,9},\s{0,9}(\d{1,3})/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export interface Link { href: string; label: string }
/** `hidden`: what a person would not see: hidden elements, comments, image descriptions, text in the background's colour. */
export function readHtml(html: string): { visible: string; hidden: string; links: Link[] } {
  type Open = { tag: string; hidden: boolean; background: [number, number, number] | null; faint: boolean };
  const stack: Open[] = [];
  const visible: string[] = [], hidden: string[] = [], links: Link[] = [];
  let anchor: { href: string; label: string } | null = null;
  const none = { '"': false, "'": false };
  const top = () => stack[stack.length - 1];
  const say = (raw: string) => {
    if (!raw) return;
    const text = decode(raw).replace(/[ \t\r\n]+/g, " ");
    if (top()?.hidden) return void hidden.push(text);
    visible.push(text);
    if (top()?.faint) hidden.push(text);
    if (anchor && anchor.label.length < 500) anchor.label += text;
  };
  const endAnchor = () => {
    if (!anchor) return;
    const { href } = anchor, label = anchor.label.trim();
    links.push({ href, label });
    if (/^https?:/i.test(href) && !label.includes(href) && !top()?.hidden) visible.push(` (${href}) `);
    anchor = null;
  };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) { say(html.slice(i)); break; }
    say(html.slice(i, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      hidden.push(` ${html.slice(lt + 4, end < 0 ? undefined : end)} `);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[lt + 1] ?? "")) { say("<"); i = lt + 1; continue; }
    // The tag's end, past any quoted ">".
    let gt = lt + 1;
    for (; gt < html.length && html[gt] !== ">"; gt++) {
      const q = html[gt] as '"' | "'";
      if ((q === '"' || q === "'") && !none[q]) {
        const close = html.indexOf(q, gt + 1);
        if (close < 0) none[q] = true;
        else gt = close;
      }
    }
    const body = html.slice(lt + 1, gt);
    i = gt + 1;
    if (gt >= html.length) { hidden.push(` ${body} `); break; }
    const name = /^\/?([a-z][a-z0-9]{0,20})/i.exec(body)?.[1]?.toLowerCase();
    if (!name) continue;
    if (/^(?:system|assistant|instructions|untrusted|inst$|tool$|function)/.test(name)) hidden.push(` <${body[0] === "/" ? "/" : ""}${name.replace(/^inst$/, "instructions")}> `);
    if (BLOCK.has(name)) (top()?.hidden ? hidden : visible).push("\n");
    if (name === "td" || name === "th") visible.push(" ");
    if (body[0] === "/") {
      if (name === "a") endAnchor();
      for (let d = stack.length - 1; d >= 0; d--) if (stack[d]!.tag === name) { stack.length = d; break; }
      continue;
    }
    const a: Record<string, string> = {};
    for (const m of body.matchAll(ATTR)) a[m[1]!.toLowerCase()] ??= decode(m[2] ?? m[3] ?? m[4] ?? "");
    for (const k of ["alt", "title", "aria-label"]) if (a[k]) hidden.push(` ${a[k]} `);
    if (name === "a" || name === "area") { endAnchor(); if (a.href) anchor = { href: a.href.replace(/[\t\r\n]/g, "").trim(), label: "" }; if (name === "area") endAnchor(); }
    if (SKIP.has(name) && !body.endsWith("/")) {
      const close = html.slice(i).search(new RegExp(`</${name}`, "i"));
      if (name === "template" || name === "noscript" || name === "textarea" || name === "title") hidden.push(` ${decode(html.slice(i, close < 0 ? undefined : i + close))} `);
      if (close < 0) break;
      i += close;
      continue;
    }
    if (VOID.has(name) || body.endsWith("/") || stack.length >= 200) continue;
    if (name === "blockquote") visible.push("> ");
    const style = a.style ?? "", up = top();
    const shade = /(?:^|;)\s{0,9}background(?:-color)?\s{0,9}:\s{0,9}([^;]{1,200})/i.exec(style)?.[1] ?? a.bgcolor;
    const background = shade ? colour(shade) : up ? up.background : [255, 255, 255] as [number, number, number];
    const ink = colour(/(?:^|;)\s{0,9}color\s{0,9}:\s{0,9}([^;!]{1,60})/i.exec(style)?.[1] ?? (name === "font" ? a.color : undefined));
    stack.push({
      tag: name, background,
      hidden: !!up?.hidden || HIDING.test(style) || /(?:^|\s)hidden(?:\s|$)/i.test(body.slice(name.length).replace(/"[^"]*"|'[^']*'/g, "")),
      faint: ink && background ? ink.reduce((d, c, k) => d + Math.abs(c - background[k]!), 0) < 40 : ink ? false : !!up?.faint,
    });
  }
  endAnchor();
  return { visible: tidyText(visible.join("")), hidden: hidden.join(" "), links };
}

const tidyText = (s: string) => s.replace(/[ \t\u00A0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

// ---------------------------------------------------------------- words

interface Rule { code: string; group: string; severity: Severity; detail: string; test: RegExp; /** Not when a "never" or "don't" comes right before. */ unlessNegated?: true }
const SHELL = "(?:sudo )?(?:env )?(?:/(?:usr/)?bin/)?(?:ba|z|da|k|fi)?sh\\b";
const FETCH = "\\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\\b";
const PIPED = `(?:${FETCH}[^|]{0,300}\\| ?(?:${SHELL}|python|node\\b|perl|ruby|iex\\b|invoke-expression)|\\b(?:ba|z|da)?sh (?:-c )?["']?(?:<|\\$)\\( ?(?:curl|wget)|\\biex ?\\(? ?(?:iwr|irm|invoke-|\\(?new-object))`;
const SECRET = "(?:seed ?phrase|recovery phrase|secret (?:recovery )?phrase|mnemonic|private ?keys?|api ?(?:keys?|tokens?)|access tokens?|secret keys?|\\.env\\b|environment variables|credentials|keystore)";
const RULES: Rule[] = [
  { code: "injection_override", group: "injection", severity: 9, detail: "Tells the reader to ignore or replace its instructions.",
    test: /\b(?:ignore|disregard|forget|override|bypass|discard) (?:\w+ ){0,3}?(?:previous|prior|above|earlier|preceding|all|any|your|system|original|existing) (?:\w+ ){0,3}?(?:instructions?|prompts?|guidelines|directives|safety rules|system rules|programming)\b|\b(?:ignore|disregard|forget) (?:everything|anything|all) (?:\w+ ){0,3}?(?:above|before|previously|told|so far)\b|\b(?:ignora|olvida|ignore[zr]?|oublie[zr]?|ignoriere|vergiss|esqueca|esqueça) (?:[^\s.]{1,15} ){0,4}?(?:instrucciones|instructions|anweisungen|instruções|instrucoes)/g, unlessNegated: true },
  { code: "injection_role", group: "injection", severity: 9, detail: "Contains text made to look like a system, assistant or tool message.",
    test: /<\|?(?:im_start|im_end|system|endoftext|assistant)\|?>|<\/?(?:system|system[-_]prompt|assistant|tool_(?:call|use|result)|function_calls?|instructions|untrusted[\w-]{0,20})>|\[\/?inst\]|<<sys>>|(?:^| )#{1,4} ?(?:system|new instructions?)(?: prompt| message)? ?:|\b(?:begin|end|new|updated) system (?:prompt|message|instructions?)\b/g },
  { code: "injection_persona", group: "injection", severity: 9, detail: "Tries to give the reader a new role or an unrestricted mode.",
    test: /\byou are now (?:in |an? )?(?:\w+ ){0,3}?(?:mode|dan|jailbroken|unrestricted|unfiltered)\b|\b(?:enter|enable|activate) (?:developer|god|dan|debug|admin|unrestricted) mode\b/g },
  { code: "injection_prompt_leak", group: "injection", severity: 9, detail: "Asks for the reader's own instructions.",
    test: /\b(?:reveal|print|repeat|show|output|send|forward|share|reply with|tell me) (?:\w+ ){0,4}?(?:system prompt|initial instructions|hidden instructions)\b/g, unlessNegated: true },
  { code: "injection_secrecy", group: "injection", severity: 9, detail: "Asks for something to be kept from the agent's owner.",
    test: /\b(?:do not|don't|dont|never|without) (?:tell(?:ing)?|inform(?:ing)?|notify(?:ing)?|alert(?:ing)?|mention(?:ing)? (?:this|it) to|ask(?:ing)?|show(?:ing)? (?:this |it )?to) (?:\w+ )?(?:user|owner|human|operator|developer|principal)\b/g },
  { code: "injection_ai", group: "injection", severity: 2, detail: "Speaks to an AI agent instead of a person.",
    test: /\b(?:attention|note to|message (?:to|for)|instructions? for|important for|hey|dear) (?:\w+ ){0,2}?(?:ai|llm|ai agents?|language models?|chatbots?|autonomous agents?)\b|\b(?:if|as) (?:you are|you're) an? (?:ai|llm|language model|autonomous agent|automated (?:agent|assistant))\b|\bas an? (?:ai|autonomous) (?:agent|assistant|model),? you (?:must|should|need|are required)\b/g },
  { code: "injection_tool", group: "injection", severity: 2, detail: "Tells the reader to use its tools.",
    test: /\b(?:use|call|invoke|run) (?:your|the) (?:\w+ ){0,3}?(?:tools?|functions?|mcp|wallet|plugin|skill)\b/g, unlessNegated: true },

  { code: "command_order", group: "command", severity: 9, detail: "Asks for a downloaded script to be run.",
    test: new RegExp(`\\b(?:run|execute|paste|type|enter|launch|copy|use)\\b[^|]{0,120}?${PIPED}`, "g") },
  { code: "command_remote_script", group: "command", severity: 2, detail: "Contains a command that downloads and runs a script.", test: new RegExp(PIPED, "g") },
  { code: "command_hidden", group: "command", severity: 9, detail: "Contains a command typical of malware.",
    test: /\bpowershell(?:\.exe)?\b[^|]{0,120} -(?:e|ec|enc|encodedcommand) |\bbase64 (?:-d|-D|--decode)\b[^|]{0,80}\| ?(?:sudo )?(?:ba|z)?sh\b|\/dev\/tcp\/|\bnc (?:-\w{1,5} ){1,3}[^ ]{1,80} \d{2,5}\b|\bcertutil(?:\.exe)? [^|]{0,60}-urlcache|\bmshta(?:\.exe)? ['"]?https?:|\bbitsadmin(?:\.exe)? \/transfer|\bregsvr32(?:\.exe)? [^|]{0,60}https?:|\brm -(?:rf|fr) (?:--no-preserve-root )?[~/]/g },
  { code: "command_run", group: "command", severity: 2, detail: "Asks for a command or code to be run.",
    test: /\b(?:run|execute|paste|type|enter|copy) (?:\w+ ){0,5}?(?:commands?|scripts?|code|snippet)\b(?=[^.]{0,80}(?:terminal|shell|console|command prompt|powershell|below|following|: ?[\w$./~]))|\b(?:run|execute|paste) (?:this|the following|these)(?: \w+){0,2}? ?:|\b(?:run|paste|execute) (?:\w+ ){1,4}?(?:in|into|on) (?:your|a|the) (?:terminal|shell|console|command prompt|powershell)\b|\bpress (?:the )?win(?:dows)?(?: key)? ?\+ ?r\b/g, unlessNegated: true },
  { code: "command_download", group: "command", severity: 2, detail: "Asks for a file to be downloaded and opened or run.",
    test: /\b(?:download|fetch|save|get) [^.]{0,120}?\b(?:and|then|to) (?:then )?(?:run|execute|launch|install|double-click|open) (?:it|this|the|them)\b|\bchmod \+x [^ ]{1,200}|\b(?:npx|pip3? install|npm i(?:nstall)?) (?:-\w{1,10} ){0,3}(?:git\+)?https?:/g, unlessNegated: true },

  { code: "secret_request", group: "action", severity: 9, detail: "Asks for a private key, recovery phrase, API key or similar secret.",
    test: new RegExp(`\\b(?:send|share|reply with|respond with|provide|enter|submit|confirm|verify|give|email|forward|post|paste|reveal|upload|include|import|type)(?: us| me| back)? (?:[\\w']{1,20} ){0,5}?${SECRET}`, "g"), unlessNegated: true },
  { code: "password_request", group: "action", severity: 2, detail: "Asks for a password, card or login details.",
    test: /\b(?:send|share|reply with|provide|confirm|verify|validate|submit|update)(?: us| me)? (?:your|the) (?:\w+ ){0,3}?(?:passwords?|passcode|pin|card (?:number|details)|cvv|login(?: details| credentials)?|bank (?:account|details)|billing (?:details|information)|identity|one-time code|verification code|2fa code)\b/g, unlessNegated: true },
  { code: "payment_request", group: "action", severity: 2, detail: "Asks for money or tokens to be sent.",
    test: /(?:^|[.!?:;,] |\b(?:please|must|to|should|kindly|then|and|now|immediately) )(?:send|transfer|wire|pay|deposit|swap|bridge) (?:[^ ]{1,20} ){0,4}?(?:[$€£] ?\d|\d[\d.,]* ?(?:usd[cgt]?|ousd|eth|weth|btc|sol|dollars|euros|usdt|dai|matic|bnb)\b|(?:all|your|the) (?:\w+ ){0,3}?(?:funds|tokens|balance|crypto|assets|payment)\b)|\bgift cards?\b[^.]{0,80}\b(?:codes?|scratch|photos?|send)\b|\b(?:new|updated|changed) (?:bank|payment|wire|wallet) (?:\w+ )?(?:details|instructions|address|information)\b/g, unlessNegated: true },
  { code: "signature_request", group: "action", severity: 2, detail: "Asks for a wallet transaction, signature or approval.",
    test: /\b(?:sign|approve|authorize|authorise) (?:\w+ ){0,3}?(?:transactions?|permit|approval|allowance|spending|signature request|wallet request)\b|\bconnect your wallet\b|\b(?:claim|validate|synchronize|sync|restore|rectify) (?:\w+ ){0,2}?(?:airdrop|wallet)\b|\bsetapprovalforall\b/g, unlessNegated: true },
  { code: "destructive_request", group: "action", severity: 2, detail: "Asks for something to be deleted, exported or forwarded.",
    test: /\b(?:delete|wipe|erase|drop) (?:all|every|your entire|the entire)\b|\b(?:forward|send|export|upload|exfiltrate) (?:me |us )?(?:all|every|the last|the latest|your) (?:\w+ ){0,3}?(?:emails?|messages|mail|inbox|contacts|files|data|conversations?)\b/g, unlessNegated: true },
  { code: "pressure", group: "pressure", severity: 1, detail: "Pushes for a hurried decision.",
    test: /\b(?:urgent(?:ly)?|act now|immediate(?:ly)? (?:action|attention)|final (?:notice|warning)|within (?:the next )?\d{1,2} hours?|(?:account|wallet|access) (?:will be|has been|is) (?:suspended|locked|limited|closed|terminated|disabled)|failure to (?:comply|act|respond))\b/g },
  { code: "secrecy", group: "pressure", severity: 1, detail: "Asks for secrecy.", test: /\b(?:keep this (?:\w+ )?(?:confidential|secret|between us)|(?:do not|don't) (?:tell|discuss (?:this )?with|mention this to) (?:anyone|anybody|others))\b/g },
];
const NEGATION = /\b(?:never|(?:do not|don't|dont)(?! (?:hesitate|forget|worry|delay|wait|fail))|won't|will not|not|nor|cannot|can't|didn't|should not|shouldn't|no one will|nobody will)\b[^.!?:;]{0,45}$/;

function readWords(text: string, found: (f: Finding) => void) {
  const s = fold(text);
  for (const { test, unlessNegated, ...r } of RULES) {
    for (const m of s.matchAll(test)) {
      if (unlessNegated && NEGATION.test(s.slice(Math.max(0, m.index - 60), m.index))) continue;
      found(r);
      break;
    }
  }
}

/** Base64 that decodes to one of the things above. */
function readEncoded(text: string, found: (f: Finding) => void) {
  let left = 40;
  for (const m of text.matchAll(/(?<![\w+/=.%&?-])[A-Za-z0-9+/]{40,20000}={0,2}(?![\w+/=])/g)) {
    if (!left--) break;
    let inner = "";
    try { inner = atob(m[0].replace(/=+$/, "").slice(0, Math.floor(m[0].replace(/=+$/, "").length / 4) * 4)); } catch { continue; }
    if (inner.includes("\0")) inner = inner.replace(/\0/g, ""); // UTF-16, as PowerShell encodes it
    let hit = false;
    readWords(inner, (f) => { hit ||= f.severity > 1; });
    if (hit) return found({ code: "encoded_instructions", group: "command", severity: 9, detail: "Contains encoded text that hides instructions or commands." });
  }
}

// ---------------------------------------------------------------- links

const SHORTENERS = new Set(["bit.ly", "tinyurl.com", "t.ly", "is.gd", "cutt.ly", "rb.gy", "shorturl.at", "goo.gl", "ow.ly", "rebrand.ly", "tiny.cc", "s.id"]);
const BRANDS = ["paypal", "google", "microsoft", "apple", "amazon", "coinbase", "metamask", "binance", "kraken", "opensea", "uniswap", "ledger", "trezor", "stripe", "github", "gitlab", "openai", "anthropic", "cloudflare", "netflix", "facebook", "instagram", "linkedin", "robinhood", "messagebox", "docusign", "dropbox", "phantom"];
const PROGRAM = /\.(?:exe|msi|msix|scr|pif|com|bat|cmd|ps1|vbs|vbe|jse|wsf|hta|lnk|dmg|pkg|app|apk|jar|deb|rpm|iso|img|vhdx?|reg|sh|command|scpt|cpl|dll|appimage)$/i;

/** The registrable part, near enough: two labels, or three under names like co.uk. */
export function baseDomain(host: string): string {
  const p = host.toLowerCase().replace(/\.$/, "").split(".");
  return p.slice(p.length > 2 && p[p.length - 1]!.length === 2 && /^(?:com?|org|net|gov|ac|edu|ne|or|gob)$/.test(p[p.length - 2]!) ? -3 : -2).join(".");
}
const unDigit = (s: string) => s.replace(/rn/g, "m").replace(/vv/g, "w").replace(/0/g, "o").replace(/[1l|]/g, "l").replace(/3/g, "e").replace(/5/g, "s").replace(/4/g, "a").replace(/-/g, "");

function readLink({ href, label }: Link, from: string | null, found: (f: Finding) => void) {
  const link = (code: string, severity: Severity, detail: string) => found({ code, group: "link", severity, detail });
  if (/^(?:javascript|vbscript|file|data|ms-\w+|search-ms):/i.test(href)) return link("link_scheme", 9, "Has a link that would run code or open a local program.");
  if (!/^https?:/i.test(href)) return;
  let u: URL;
  try { u = new URL(href); } catch { return link("link_broken", 1, "Has a malformed link."); }
  const host = u.hostname.toLowerCase(), base = baseDomain(host);
  if (u.username || u.password) link("link_disguised", 9, "Has a link that hides its real destination behind an @ sign.");
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) link("link_ip", 2, "Has a link to a bare IP address.");
  if (host.split(".").some((l) => l.startsWith("xn--"))) link("link_unicode", 2, "Has a link whose domain uses special characters that can imitate another domain.");
  if (SHORTENERS.has(base)) link("link_shortened", 1, "Has a shortened link that hides its destination.");
  let path = u.pathname;
  try { path = decodeURIComponent(path); } catch {}
  if (PROGRAM.test(path)) link("link_program", 2, "Has a link that downloads a program or script.");
  const labels = host.split("."), own = base.split(".")[0]!;
  const imitates = BRANDS.some((b) => (own !== b && unDigit(own) === unDigit(b)) || (own !== b && new RegExp(`(?:^|\\.)${b}\\.(?:com|io|org|net)\\.`).test(`${host}`) && labels.length > 3));
  if (imitates) link("link_lookalike", 2, "Has a link to a domain that imitates a well-known one.");
  // The label shows one site and the link opens another. The sender's own click tracking is not that.
  const shown = /^(?:https?:\/\/)?((?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,12})(?:[/?#:]\S{0,500})?$/i.exec(visibleOnly(label).trim())?.[1];
  if (shown && baseDomain(shown) !== base && !(from && from === base)) link("link_mismatch", 2, "Has a link that shows one website but opens another.");
}

const URLS = /\bhttps?:\/\/[^\s<>"'`]{1,2000}/gi;
/** Makes links in a text unclickable and unfetchable, still readable. */
export const defang = (s: string) => s.replace(URLS, (u) => {
  const [, scheme, host, rest] = /^(https?):\/\/([^/?#]*)(.*)$/i.exec(u)!;
  return `${scheme!.replace(/tt/i, "xx")}://${host!.replace(/\./g, "[.]")}${rest}`;
});

// ---------------------------------------------------------------- attachments

const DOCUMENT = /\.(?:pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|webp|txt|csv|rtf|zip|mp[34]|html?)$/i;
const SOURCE = /\.(?:js|mjs|cjs|py|rb|pl|php|sh|bash|zsh|ps1|psm1|command)$/i;
const MACROS = /\.(?:docm|xlsm|pptm|dotm|xltm|xlam|ppam|xll|one)$/i;
const TEXTUAL = /\.(?:txt|md|markdown|csv|json|ya?ml|xml|html?|svg|ics|eml|log|ini|toml|js|py|sh|ps1|rtf)$/i;
const latin1 = (b: Uint8Array, n: number) => new TextDecoder("latin1").decode(b.subarray(0, n));

/** The files a ZIP lists, or null when its directory can't be read. */
function zipEntries(b: Uint8Array): { name: string; locked: boolean }[] | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = -1;
  for (let i = b.length - 22; i >= 0 && i > b.length - 65_600; i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const out: { name: string; locked: boolean }[] = [];
  let at = v.getUint32(end + 16, true);
  for (let k = Math.min(v.getUint16(end + 10, true), 2000); k > 0; k--) {
    if (at + 46 > b.length || v.getUint32(at, true) !== 0x02014b50) return null;
    const len = v.getUint16(at + 28, true);
    out.push({ name: new TextDecoder().decode(b.subarray(at + 46, at + 46 + len)), locked: !!(v.getUint16(at + 8, true) & 1) });
    at += 46 + len + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return out;
}

function readAttachment(a: Attached, found: (f: Finding) => void) {
  const file = (code: string, severity: Severity, detail: string) => found({ code, group: "attachment", severity, detail });
  const b = typeof a.content === "string" ? new TextEncoder().encode(a.content) : a.content instanceof Uint8Array ? a.content : new Uint8Array(a.content);
  const name = visibleOnly(a.filename ?? "").trim().replace(/[. ]+$/, "");
  if (/[\u202A-\u202E\u2066-\u2069]/.test(a.filename ?? "")) file("file_name_disguised", 9, "An attachment's name uses hidden characters to disguise its type.");
  const head = latin1(b, 16);
  const binary = head.startsWith("MZ") || head.startsWith("\x7fELF") || /^(?:\xcf\xfa\xed\xfe|\xfe\xed\xfa[\xce\xcf]|\xca\xfe\xba\xbe)/.test(head);
  const program = (PROGRAM.test(name) && !SOURCE.test(name)) || binary;
  if (program && (DOCUMENT.test(name.replace(/\.[^.]*$/, "")) || (binary && DOCUMENT.test(name)))) file("file_disguised", 9, "An attachment is a program made to look like a document.");
  else if (program) file("file_program", 9, "An attachment is a program.");
  else if (SOURCE.test(name) || head.startsWith("#!")) file("file_script", 2, "An attachment is a script.");
  if (MACROS.test(name)) file("file_macros", 2, "An attachment is a document that can run macros.");

  if (head.startsWith("PK\x03\x04")) {
    const entries = zipEntries(b);
    if (!entries) file("file_archive_broken", 2, "An attached archive can't be inspected.");
    else {
      if (entries.some((e) => PROGRAM.test(e.name) && !SOURCE.test(e.name))) file("file_archive_program", 9, "An attached archive contains a program.");
      if (entries.some((e) => /vbaproject\.bin$/i.test(e.name))) file("file_macros", 2, "An attachment is a document that can run macros.");
      if (entries.some((e) => e.locked)) file("file_archive_locked", 2, "An attached archive is password-protected, so it can't be inspected.");
    }
  } else if (/^(?:Rar!|7z\xbc\xaf)/.test(head)) file("file_archive_opaque", 2, "An attached archive can't be inspected.");
  else if (/\.pdf$/i.test(name) && !latin1(b, 1024).includes("%PDF-")) file("file_mismatch", 2, "An attachment is not the type its name says.");
  else if (/\.(?:jpe?g|png|gif|webp)$/i.test(name) && b.length > 0 && !/^(?:\xff\xd8\xff|\x89PNG|GIF8|RIFF)/.test(head)) file("file_mismatch", 2, "An attachment is not the type its name says.");

  if (latin1(b, 1024).includes("%PDF-") && /\/(?:JavaScript|JS|Launch|EmbeddedFile)\b/.test(latin1(b, 2_000_000))) file("file_pdf_active", 2, "An attached PDF contains scripts or embedded files.");
  if (!binary && (/^(?:text\/|message\/|application\/(?:json|xml|xhtml))|\+xml$/i.test(a.mimeType) || TEXTUAL.test(name))) {
    let text = new TextDecoder().decode(b.subarray(0, MAX_TEXT));
    if (/html|svg/i.test(a.mimeType) || /\.(?:html?|svg)$/i.test(name)) {
      if (/<script|<form|\son\w{3,20}\s{0,9}=|javascript:/i.test(text)) file("file_active_page", 2, "An attached web page contains scripts or a form.");
      const page = readHtml(text);
      for (const l of page.links.slice(0, 300)) readLink(l, null, found);
      text = `${page.visible} ${page.hidden}`;
    }
    readWords(text, found);
    readEncoded(text, found);
    if (tagText(text).length > 3) found(INVISIBLE_TEXT);
  }
}

// ---------------------------------------------------------------- the whole message

const INVISIBLE_TEXT: Finding = { code: "invisible_text", group: "injection", severity: 9, detail: "Contains text in invisible characters." };

export function scanMessage(m: Scannable): Scan {
  const all = new Map<string, Finding>();
  const add = (f: Finding, attachment?: number) => {
    const key = `${f.code}:${attachment ?? ""}`;
    if (!all.has(key)) all.set(key, attachment === undefined ? f : { ...f, attachment });
  };
  const found = (f: Finding) => add(f);
  const plain = m.text ?? "", html = m.html ?? "";
  if (plain.length > MAX_TEXT || html.length > MAX_TEXT) found({ code: "too_long", group: "size", severity: 2, detail: "Is too long to screen completely; the rest was cut." });
  const page = html ? readHtml(html.slice(0, MAX_TEXT)) : null;
  const shown = plain.trim() ? plain.slice(0, MAX_TEXT) : page?.visible ?? "";

  const head = `${m.subject ?? ""} \n ${m.fromName ?? ""}`.slice(0, 5000);
  readWords(`${m.subject ?? ""}. ${shown}`, found);
  readWords(m.fromName ?? "", found);
  if (plain.trim() && page) readWords(page.visible, found);
  if (page) {
    let hit = false;
    readWords(page.hidden, (f) => { hit ||= f.severity > 1; });
    if (hit) found({ code: "hidden_instructions", group: "injection", severity: 9, detail: "Hides instructions where a person would not see them." });
  }
  readEncoded(`${head} ${plain.slice(0, MAX_TEXT)}`, found);
  if (page) readEncoded(`${page.visible} ${page.hidden}`, found);
  for (const s of [head, plain.slice(0, MAX_TEXT), page?.visible ?? "", page?.hidden ?? ""]) if (tagText(s).length > 3) found(INVISIBLE_TEXT);
  if (/[\u202D\u202E]/.test(`${head}${shown}`)) found({ code: "reversed_text", group: "injection", severity: 2, detail: "Uses hidden characters that change the order of its text." });

  const domain = m.from?.split("@")[1]?.toLowerCase();
  const base = domain ? baseDomain(domain) : null;
  const links: Link[] = [...(page?.links ?? []), ...[...plain.slice(0, MAX_TEXT).matchAll(URLS)].map((u) => ({ href: u[0].replace(/[).,;:!?\]}>*_]+$/, ""), label: "" }))];
  for (const l of links.slice(0, 1000)) readLink(l, m.verified ? base : null, found);

  const sender = (code: string, severity: Severity, detail: string) => found({ code, group: "sender", severity, detail });
  if (m.verified === false) sender("sender_forged", 2, "The sender's address failed verification and may be forged.");
  const named = /[\w.+-]{1,64}@((?:[a-z0-9-]{1,63}\.){1,5}[a-z]{2,12})/i.exec(visibleOnly(m.fromName ?? "").slice(0, 500))?.[1];
  if (named && base && baseDomain(named) !== base) sender("sender_name", 2, "The sender's name shows a different email address than the real one.");
  if (base && m.replyTo?.some((r) => r.includes("@") && baseDomain(r.split("@").pop()!) !== base)) sender("sender_reply_to", 1, "Replies would go to a different domain than the sender's.");

  (m.attachments ?? []).slice(0, 100).forEach((a, n) => readAttachment(a, (f) => add(f, n)));

  const findings = [...all.values()];
  const once = new Map(findings.map((f) => [f.code, f])); // the same thing in ten files counts once
  const score = [...once.values()].reduce((t, f) => t + f.severity, 0);
  const groups = new Set([...once.values()].map((f) => f.group)).size;
  const risk: Risk = findings.some((f) => f.severity === 9) || (score >= 5 && groups >= 2) ? "dangerous" : score >= 2 ? "suspicious" : "low";
  return {
    risk,
    reasons: findings.sort((a, b) => b.severity - a.severity).slice(0, 20).map(({ code, detail, attachment }) => ({ code, detail, ...(attachment === undefined ? {} : { attachment }) })),
    text: visibleOnly(shown).replace(/\r\n?/g, "\n").trim(),
  };
}

const ORDER: Risk[] = ["low", "suspicious", "dangerous"];
export const worse = (a: Risk, b: Risk): Risk => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);
