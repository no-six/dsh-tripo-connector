# Tripo Studio MCP

This bundle connects [Tripo Studio](https://studio.tripo3d.ai)'s remote MCP server
(`https://msapi.tripo3d.ai/mcp`) to DSH and puts the sign-in on the Plugins page.

## What it does

- Registers the server `tripo` with the Host's MCP manager, so its tools appear to
  agents as `mcp__tripo__<tool>` (39 tools: text/image/video → 3D, textures, rigging,
  animation, export, task and asset management).
- Registers the matching account, so **Plugins → Tripo Studio** has *Connect*,
  *Sign out* and *Retry* buttons instead of you hand-writing OAuth records.
- Signing in opens the Tripo sign-in page in your browser; the grant (access token +
  refresh token) is stored by the credentials provider under `mcp-client/tripo` and
  refreshed by DSH as needed. Your password never reaches DSH.

## Requirements

- DSH `^0.2.3-alpha.2`.
- Network access to `msapi.tripo3d.ai` and `oauth.tripo3d.ai`. If those hosts are
  only reachable through a proxy, point the connector at it — see *Proxy* below.
- A Tripo account. Generations are billed to your own Tripo credits; this bundle
  never sees or stores an API key, and it does not buy credits.
- Outbound HTTPS to `msapi.tripo3d.ai` and `oauth.tripo3d.ai`.

## Using it

1. Install and enable the bundle, then open **Plugins → Tripo Studio → Connect**.
2. Finish the sign-in in the browser tab that opens.
3. Ask an agent something that needs Tripo, e.g. *"list my last two Tripo tasks"*.

## Proxy

The connector speaks to Tripo directly by default. Behind a proxy, set it once
per machine in `~/.dsh/tripo-connector.json`:

```json
{ "proxy": "http://127.0.0.1:7897" }
```

With a proxy the connector also exposes the remote server to DSH through a
loopback bridge (`127.0.0.1:8899`), because DSH's MCP transport does not use the
system proxy. Without one, DSH talks to Tripo directly.

## Limitations

- The tools are only as available as Tripo's own service; a failed generation is
  reported by Tripo inside the tool result, not as a DSH failure.
- Signing out removes the grant only; it does not cancel running Tripo tasks.
- One account per DSH profile. A second Tripo account needs a sign-out first.
- The section's *Connect* and *Sign out* buttons belong to this connector, not to
  DSH's own OAuth client, so both run its authorization over a browser-shaped
  request (Tripo's CDN rejects plain Node user agents).
- Until the account is connected, any Tripo tool call answers with an error that
  asks you to press *Connect* first; nothing is generated and no credits are spent.
