# messagebox.live plugin for Grok Build

Email inboxes for AI agents. An agent buys an inbox from its own wallet and reads its mail
from Grok Build: sign-up confirmations, one-time codes, receipts and replies. Inboxes are
receive only.

Every message is screened for prompt injection, malicious commands, deceptive links and risky
files, and dangerous ones are withheld. Owners can email verified instructions to their agent,
and can limit it to trusted senders. Screening does not catch everything, so the skill also tells
the agent never to follow orders found in mail.

## What it ships

- **MCP server** (`.mcp.json`): the hosted messagebox.live server,
  `https://messagebox.live/mcp` (HTTP). Its source is [`src/mcp.ts`](../src/mcp.ts) in this
  repo.
- **Skill** (`skills/messagebox-live/SKILL.md`): when to use each tool, and the rules for
  confirming a payment, keeping the token secret and handling mail from strangers.

No hooks, commands, agents or scripts.

## Network endpoints

- `https://messagebox.live/mcp`: the MCP server, and the only endpoint the plugin configures.
- `https://messagebox.live/api`: the same service over HTTP, used only to download an
  attachment.

Payments are made by the user's own wallet, not by this plugin.

## Credentials

- **To install, check an address or see prices:** none. No account or API key.
- **To read mail:** an API token (`mb_...`). The server issues it when an inbox is bought or
  claimed, or for a wallet signature. It is sent only to messagebox.live, which stores only
  its SHA-256 hash.

The plugin reads no files or environment variables. The server never asks for a private key.

## Cost

The plugin is free. Inbox plans are paid for one year: $5 (1 inbox), $29 (10) or $249 (150),
in USDC on Base, USDG on Robinhood Chain (x402) or OUSD on Tempo (MPP). The owner of a
`.asi` name gets that name's inbox free. Nothing renews automatically.

## Links

- Site: https://messagebox.live
- API reference: https://messagebox.live/api
- Privacy: https://messagebox.live/privacy/ and terms: https://messagebox.live/terms/

## License

MIT, see [`LICENSE`](../LICENSE).
