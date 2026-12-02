# dsh-tripo-connector

Tripo Studio's MCP server, connected to [DSH](https://github.com/deepseek-ai) with a
**Connect** button that actually works.

<p align="center">
  <img src="docs/logo.png" width="120" alt="">
</p>

- endpoint: `https://msapi.tripo3d.ai/mcp` (streamable HTTP, OAuth 2.1 + DCR + PKCE)
- server name: `tripo` → tools appear as `mcp__tripo__*` (39 of them)
- credential record: `mcp-client/tripo`
- no API key, no environment variables, no local Tripo install

## Install

Clone this repo, then either

1. **Plugins → Add plugin → local directory**, and pick the checkout, or
2. `dsh plugin install ./dsh-tripo-connector` in a terminal where `dsh` is on
   PATH (the desktop app ships the same command; it is just not on PATH by
   default).

Then open **Plugins → Tripo Studio → Connect**. A browser tab opens, you approve
in Tripo, and the tab lands on a page that says it worked. The grant is stored in
DSH's credential store; later starts reuse it.

Until you connect, a Tripo tool call answers with one sentence asking you to press
Connect — it never starts a generation, and never spends credits, on its own.

<p align="center">
  <img src="docs/landing-dark.png" width="420" alt="the page after signing in">
</p>

## Why this is a plugin

DSH authorizes MCP servers through its MCP manager, and only a *registered
connector account* gets a Connect button: `mcpManager.startAuthorization` is not
exposed to the browser, and a server added purely through configuration has no
account section to click. This bundle is that registration.

It also has to own the OAuth flow, because Tripo's endpoints sit behind a CDN that
rejects non-browser user agents: DSH's own client gets `403 Error 1010` on both
`/oauth2/register` and `/oauth2/token`. The connector sends browser-shaped requests
(through your proxy, if you run one) and hands DSH a grant it can use.

## Configuration

Optional, machine-local file `~/.dsh/tripo-connector.json`:

```json
{ "proxy": "http://127.0.0.1:7897" }
```

| key | default | meaning |
|---|---|---|
| `proxy` | — | HTTP proxy for the OAuth calls and for the loopback bridge. Also read from `HTTPS_PROXY`. Without it the connector talks to Tripo directly. |
| `port` | `8899` | loopback bridge (`http://127.0.0.1:8899/mcp`). The MCP client connects here; the bridge adds `Authorization` and forwards. |
| `callbackPort` | `8901` | where Tripo redirects after sign-in (`http://127.0.0.1:8901/callback`). |

Nothing here is sent anywhere; the file is not part of the bundle.

## What it registers

| piece | id | what it does |
|---|---|---|
| MCP server | `tripo` | the endpoint the manager connects to |
| connector account | `mcp:tripo` | the Plugins page section with Connect / Sign out |
| loopback bridge | `127.0.0.1:8899` | forwards MCP traffic and injects the access token, refreshing it when it is close to expiry |

## Troubleshooting

| symptom | what to check |
|---|---|
| Connect opens nothing | proxy setting; `~/.dsh/tripo-connector.log` is written on every step |
| "Authorization was not completed" | the redirect port was taken, or the browser never reached `http://127.0.0.1:8901/callback` |
| tools answer "not connected yet" | press Connect in Plugins, then retry the tool |
| sign-in works but tools fail | the grant is fine; the bridge could not reach Tripo — check the proxy and the log |

## Layout

| file | purpose |
|---|---|
| `index.js` | registers the server, the loopback bridge and the connector account; runs the OAuth flow |
| `page.js` | the page the browser lands on after sign-in (dark/light, English/Chinese) |
| `cordis.patch.yml` | inserts the plugin row; the server is registered in code, not in config |
| `locale/*.json` | Plugin Manager title and description |
| `docs/DETAIL.md` | the Plugins detail page |
| `icon.svg` | the mark (`docs/logo.png` is the same thing rendered) |

## License

MIT. Tripo Studio is a separate service with its own terms and credit pricing;
this connector only moves OAuth tokens and MCP frames.
