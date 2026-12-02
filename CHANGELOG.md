# Changelog

## 0.1.0 — 2026-12-02

First working version, extracted from the game-studio workspace where it was built.

- registers the `tripo` MCP server and a connector account (`mcp:tripo`) so the
  Plugins page has a real Connect / Sign out
- owns the OAuth flow: DCR, PKCE, loopback callback, browser-shaped requests so
  Tripo's CDN does not answer `403 Error 1010`
- loopback bridge on `127.0.0.1:8899` injects the access token and refreshes it
  before expiry, so the MCP client never sees the grant
- no authorization on start-up; a tool call while disconnected returns one
  sentence asking for the sign-in
- the page after sign-in is a card (dark/light, English/Chinese) instead of a line
  of plain text
