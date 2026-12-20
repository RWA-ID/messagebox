// Reads the test inbox (testbox@messagebox.live) with the token in .test-wallet.json.
// Usage: node scripts/read-test.mjs          list messages
//        node scripts/read-test.mjs <id>     one message, parsed
import { readFileSync } from "node:fs";

const w = JSON.parse(readFileSync(new URL("../.test-wallet.json", import.meta.url), "utf8"));
const base = `https://messagebox.live/api/inboxes/${w.inbox}/messages`;
const get = async (url) => (await fetch(url, { headers: { Authorization: `Bearer ${w.token}` } })).json();

const id = process.argv[2];
if (id) {
  const m = await get(`${base}/${id}`);
  console.log(`From:    ${m.from}\nSubject: ${m.subject}\nDate:    ${m.received_at}\nTo:      ${m.to}\n\n${m.text ?? "(no text part)"}`);
  if (m.attachments?.length) console.log("\nAttachments:", m.attachments.map((a) => `${a.n}: ${a.filename} (${a.bytes} bytes)`).join(", "));
} else {
  const l = await get(base);
  if (!l.messages) console.log(l);
  else {
    console.log(`${l.inbox}: ${l.messages.length} message(s)`);
    for (const m of l.messages) console.log(`${m.id}  ${m.received_at}  ${m.from}  ${m.subject ?? ""}`);
  }
}
