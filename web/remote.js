// The owner settings page: connect the wallet, sign once to open an inbox's settings, once to save them.
// Source of public/remote/app.js: `npm run build:web`.
import { api, busy, calm, connectStep, copyButton, short } from "./wallet.js";

const $ = (id) => document.getElementById(id);
let wallet = null, current = null; // current: the settings on screen, as the server gave them

const error = (id, text) => { $(id).textContent = text || ""; $(id).hidden = !text; };
const lines = (el) => [...new Set(el.value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];

const { sign } = connectStep({
  walletsEl: $("wallets"), connectedEl: $("connected"),
  onChange(next) {
    wallet = next;
    $("stepInbox").setAttribute("aria-disabled", String(!wallet));
    $("inbox").disabled = $("openBtn").disabled = !wallet;
    // Another wallet may not be allowed to see or change these.
    current = null;
    $("stepSettings").hidden = $("stepDone").hidden = true;
    error("inboxError");
  },
});
const asked = new URLSearchParams(location.search).get("inbox");
if (asked) $("inbox").value = asked;

// ---------------------------------------------------------------- open
$("stepInbox").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!wallet) return;
  error("inboxError"); busy($("openBtn"), true);
  $("stepSettings").hidden = $("stepDone").hidden = true;
  try {
    let inbox = $("inbox").value.trim().toLowerCase();
    if (/^[^@]+\.asi$/.test(inbox)) inbox = `${inbox.slice(0, -4)}@asi.messagebox.live`;
    else if (!inbox.includes("@")) inbox += "@messagebox.live";
    $("inbox").value = inbox;
    const m = await api(`/api/remote/view/message?inbox=${encodeURIComponent(inbox)}&wallet=${wallet}`);
    const signature = await sign(m.message);
    show(await api("/api/remote/view", { method: "POST", body: { inbox: m.inbox, wallet: m.wallet, time: m.time, signature } }));
    $("stepSettings").scrollIntoView({ behavior: calm(), block: "start" });
  } catch (e) {
    error("inboxError", e.message);
  } finally {
    busy($("openBtn"), false);
  }
});

function show(s) {
  current = s;
  $("settingsFor").textContent = s.inbox;
  $("senders").value = s.senders.join("\n");
  const only = Array.isArray(s.read_from);
  $("readAll").checked = !only; $("readOnly").checked = only;
  $("readFrom").value = only ? s.read_from.join("\n") : "";
  clearFound();
  $("controller").value = s.controller || "";
  $("controller").placeholder = wallet;
  $("newAddress").checked = false;
  $("newAddressRow").hidden = !s.has_command_address;
  $("stepSettings").hidden = false;
  error("saveError");
  sync();
}
function sync() { $("readFromRow").hidden = !$("readOnly").checked; }
$("readAll").addEventListener("change", sync);
$("readOnly").addEventListener("change", sync);

// ---------------------------------------------------------------- the controller, by address or by name
const isName = (v) => v.includes(".") && !v.includes("@");
let found = null, lookup = null; // found: { typed, address }
function clearFound() { clearTimeout(lookup); found = null; $("resolved").hidden = true; }
/** The address to sign for. A name is looked up, and shown with its address. */
async function controllerAddress() {
  const typed = $("controller").value.trim();
  if (!isName(typed)) return typed || undefined;
  if (found?.typed !== typed) {
    $("resolved").textContent = "Looking it up…"; $("resolved").hidden = false;
    try {
      const r = await api(`/api/resolve?name=${encodeURIComponent(typed)}`);
      if ($("controller").value.trim() !== typed) return controllerAddress();
      found = { typed, address: r.address };
    } catch (e) {
      if ($("controller").value.trim() === typed) $("resolved").textContent = e.message;
      throw e;
    }
  }
  $("resolved").textContent = found.address; $("resolved").hidden = false;
  return found.address;
}
$("controller").addEventListener("input", () => {
  clearFound();
  if (isName($("controller").value.trim())) lookup = setTimeout(() => controllerAddress().catch(() => {}), 700);
});

// ---------------------------------------------------------------- save
$("stepSettings").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!wallet || !current) return;
  error("saveError"); busy($("saveBtn"), true);
  $("stepDone").hidden = true;
  try {
    const set = {
      inbox: current.inbox, senders: lines($("senders")),
      read_from: $("readOnly").checked ? lines($("readFrom")) : "everyone",
      controller: await controllerAddress(),
      new_address: $("newAddress").checked,
    };
    const q = new URLSearchParams({ inbox: set.inbox, wallet, senders: set.senders.join(",") || "none", read_from: typeof set.read_from === "string" ? set.read_from : set.read_from.join(",") || "none" });
    if (set.controller) q.set("controller", set.controller);
    if (set.new_address) q.set("new_address", "true");
    const m = await api(`/api/remote/message?${q}`);
    const signature = await sign(m.message);
    const r = await api("/api/remote", { method: "POST", body: { ...set, wallet: m.wallet, time: m.time, signature } });
    done(r);
  } catch (e) {
    error("saveError", e.message);
  } finally {
    busy($("saveBtn"), false);
  }
});

function done(r) {
  const mine = r.controller.toLowerCase() === wallet.toLowerCase();
  $("doneText").textContent = [
    r.enabled ? `Orders accepted from ${r.senders.join(", ")}.` : "Remote control is off.",
    r.read_from === "everyone" ? "Your agent can read mail from everyone." : "Your agent can read mail from trusted senders only.",
    mine ? "" : `From now on, only ${short(r.controller)} can change these settings.`,
  ].filter(Boolean).join(" ");
  $("command").hidden = !r.command_address;
  $("commandValue").textContent = r.command_address || "";
  $("stepDone").hidden = false;
  if (mine) show({ ...r, has_command_address: current.has_command_address || !!r.command_address });
  else { current = null; $("stepSettings").hidden = true; }
  $("stepDone").scrollIntoView({ behavior: calm(), block: "center" });
}
copyButton($("copyCommand"), $("commandValue"));
