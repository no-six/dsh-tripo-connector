/**
 * Tripo Studio connector for DSH.
 *
 * Two facts about Tripo shape this plugin:
 *
 * 1. Its OAuth endpoints sit behind Cloudflare, which rejects requests whose
 *    User-Agent is not browser-like (HTTP 403, "error 1010"), so DSH's own OAuth
 *    client — a plain Node fetch — dies during dynamic registration.
 * 2. From this network the host is only reachable through an HTTP proxy; a
 *    direct connect times out.
 *
 * So the connector does three things itself: it authorizes over the proxy with a
 * browser-shaped request, it keeps the grant in DSH's credential store so tokens
 * survive restarts, and it exposes the remote server to DSH as a loopback bridge
 * that injects the bearer token. DSH sees an ordinary local MCP server.
 */
import { connect as netConnect } from 'node:net'
import { request as httpsRequest } from 'node:https'
import { connect as tlsConnect } from 'node:tls'
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { Readable } from 'node:stream'

export const name = 'dsh-tripo-connector'

const REMOTE = 'https://msapi.tripo3d.ai/mcp'
const ISSUER = 'https://oauth.tripo3d.ai'
const CREDENTIAL_KEY = 'mcp-client/tripo'
const SCOPE = 'asset:read asset:download asset:upload asset:create asset:edit task:read task:cancel offline_access'
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const LOG_FILE = '/tmp/tripo-connector.log'

const log = (level, message) => {
  try {
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${level} ${message}\n`)
  } catch {}
}

const copy = {
  title: 'Tripo Studio',
  hint: 'Authorization happens in a browser on this computer.',
  connect: 'Connect Tripo Studio',
  activation: {
    title: 'Connect Tripo Studio',
    body: 'Sign in to your Tripo account in the browser. Generations are billed to your own Tripo credits.',
    connect: 'Connect',
  },
  detail: {
    disconnected: 'Not connected to Tripo Studio.',
    waitingBrowser: 'Finish signing in, in the browser tab that just opened.',
    authorizing: 'Waiting for the browser to return the authorization code…',
    connecting: 'Connecting to Tripo Studio…',
    connected: 'Connected. Tripo tools are available to agents.',
    rejected: 'Tripo did not confirm the sign-in. Try again.',
    scope: 'Access is limited to your Tripo assets and tasks; no billing details are shared.',
  },
  signOut: { title: 'Sign out', body: 'Forget the Tripo grant on this machine. Running Tripo tasks keep running.' },
  notice: { connected: 'Tripo Studio connected', signedOut: 'Disconnected from Tripo Studio' },
}


/** What the section shows for this connector's own two-state account. */
function present(view) {
  if (view.operation) {
    return {
      phase: 'connecting',
      status: 'Waiting for the browser…',
      buttons: [],
      notes: [],
      detail: 'Finish signing in, in the browser tab that just opened.',
    }
  }
  if (view.account.phase === 'connected') {
    return {
      phase: 'connected',
      status: 'Connected',
      badge: 'Connected',
      detail: copy.detail.connected,
      buttons: [
        {
          label: 'Sign out',
          command: { kind: 'start', operation: 'sign-out' },
          confirm: { title: copy.signOut.title, body: copy.signOut.body, label: 'Sign out' },
        },
      ],
      notes: [],
    }
  }
  return {
    phase: 'disconnected',
    status: 'Not connected',
    badge: 'Not connected',
    detail: copy.detail.disconnected,
    buttons: [{ label: copy.connect, command: { kind: 'start', operation: 'connect' }, variant: 'primary' }],
    connect: { kind: 'start', operation: 'connect' },
    notes: [],
    ...(view.result?.outcome === 'failed' && view.result.failure ? { failure: { text: view.result.failure.text } } : {}),
  }
}

/**
 * The Plugins page account. DSH's manager-driven account routes Connect into
 * `mcpManager.startAuthorization`, whose OAuth client Tripo's CDN rejects, so
 * this connector registers its own source and runs the flow itself.
 */
class TripoAccount {
  constructor(ctx, { proxy, callbackPort }) {
    this.ctx = ctx
    this.proxy = proxy
    this.callbackPort = callbackPort
    this.phase = 'disconnected'
    this.result = undefined
    this.listeners = new Set()
    this.current = null
    this.pending = Promise.resolve()
  }

  notify() {
    for (const listener of this.listeners) listener()
  }

  snapshot() {
    return {
      account: { phase: this.phase },
      ...(this.current === null
        ? {}
        : { operation: { id: this.current.id, kind: this.current.kind, phase: 'waiting-browser', cancellable: false } }),
      ...(this.result === undefined ? {} : { result: this.result }),
    }
  }

  observe(listener) {
    this.listeners.add(listener)
    void this.refresh()
    return () => this.listeners.delete(listener)
  }

  async refresh() {
    if (this.current !== null) return this.pending
    const record = await this.ctx.credentials.readRecord(CREDENTIAL_KEY).catch(() => undefined)
    this.phase = record?.kind === 'grant' ? 'connected' : 'disconnected'
    this.notify()
    return this.pending
  }

  async start(kind) {
    const id = randomUUID()
    this.current = { id, kind }
    this.result = undefined
    this.notify()
    this.pending = (async () => {
      try {
        if (kind === 'sign-out') {
          await this.ctx.credentials.deleteRecord(CREDENTIAL_KEY)
          this.phase = 'disconnected'
        } else {
          await authorize(this.ctx, { proxy: this.proxy, callbackPort: this.callbackPort })
          this.phase = 'connected'
          await this.ctx.mcpManager.restart('tripo')
        }
        this.result = { id, kind, outcome: 'succeeded' }
      } catch (error) {
        this.phase = 'disconnected'
        this.result = { id, kind, outcome: 'failed', failure: { text: String(error?.message ?? error) } }
      } finally {
        this.current = null
        this.notify()
      }
    })()
    return id
  }

  async cancel() {}
}

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** One HTTPS request, direct or through an HTTP proxy. */
function request(proxy, url, options = {}) {
  if (!proxy) return directRequest(url, options)
  return proxyRequest(proxy, url, options)
}

/** No proxy configured: talk to the host directly. */
function directRequest(url, { method = 'GET', headers = {}, body } = {}) {
  const target = new URL(url)
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method,
        headers: { ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
        agent: false,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      },
    )
    req.on('error', reject)
    req.setTimeout(60_000, () => req.destroy(new Error(`request to ${target.host} timed out`)))
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/** One HTTPS request through an HTTP proxy, using a raw CONNECT tunnel. */
function proxyRequest(proxy, url, { method = 'GET', headers = {}, body } = {}) {
  const target = new URL(url)
  const proxyUrl = new URL(proxy)
  return new Promise((resolve, reject) => {
    const socket = netConnect(Number(proxyUrl.port || 80), proxyUrl.hostname)
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(error)
    }
    socket.setTimeout(60_000, () => fail(new Error(`proxy connect to ${target.host} timed out`)))
    socket.on('error', fail)
    socket.once('connect', () => {
      const auth = proxyUrl.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')}\r\n`
        : ''
      socket.write(`CONNECT ${target.hostname}:${target.port || 443} HTTP/1.1\r\nHost: ${target.hostname}:${target.port || 443}\r\n${auth}\r\n`)
    })
    let head = Buffer.alloc(0)
    const onHead = (chunk) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      socket.removeListener('data', onHead)
      const status = Number(head.subarray(0, end).toString().split(' ')[1])
      if (status !== 200) return fail(new Error(`proxy CONNECT returned ${status}`))
      start()
    }
    socket.on('data', onHead)
    const start = () => {
      const secure = tlsConnect({ socket, servername: target.hostname }, () => {
        const lines = [
          `${method} ${target.pathname}${target.search} HTTP/1.1`,
          `Host: ${target.hostname}`,
          'Accept-Encoding: identity',
          'Connection: close',
        ]
        for (const [key, value] of Object.entries(headers)) if (value !== undefined) lines.push(`${key}: ${value}`)
        if (body !== undefined) lines.push(`Content-Length: ${Buffer.byteLength(body)}`)
        secure.write(lines.join('\r\n') + '\r\n\r\n')
        if (body !== undefined) secure.write(body)
      })
      secure.on('error', fail)
      let raw = Buffer.alloc(0)
      secure.on('data', (chunk) => {
        raw = Buffer.concat([raw, chunk])
      })
      secure.on('end', () => {
        const sep = raw.indexOf('\r\n\r\n')
        if (sep < 0) return fail(new Error('malformed HTTP response from Tripo'))
        const headerText = raw.subarray(0, sep).toString()
        const status = Number(headerText.split(' ')[1])
        const responseHeaders = {}
        for (const line of headerText.split('\r\n').slice(1)) {
          const at = line.indexOf(':')
          if (at > 0) responseHeaders[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim()
        }
        let payload = raw.subarray(sep + 4)
        if (responseHeaders['transfer-encoding'] === 'chunked') payload = dechunk(payload)
        settled = true
        resolve({ status, headers: responseHeaders, body: payload })
      })
    }
  })
}

function dechunk(input) {
  const out = []
  let offset = 0
  while (offset < input.length) {
    const lineEnd = input.indexOf('\r\n', offset)
    if (lineEnd < 0) break
    const size = parseInt(input.subarray(offset, lineEnd).toString(), 16)
    if (!Number.isFinite(size) || size === 0) break
    out.push(input.subarray(lineEnd + 2, lineEnd + 2 + size))
    offset = lineEnd + 2 + size + 2
  }
  return Buffer.concat(out)
}

async function asJson(promise, label) {
  const res = await promise
  const text = res.body.toString('utf8')
  if (res.status < 200 || res.status >= 300) {
    log('WARN', `tripo ${label}: HTTP ${res.status} ${text.slice(0, 200)}`)
    throw new Error(`Tripo ${label} failed with HTTP ${res.status}`)
  }
  return JSON.parse(text)
}

const BROWSER_HEADERS = { accept: 'application/json', 'user-agent': UA, origin: ISSUER, referer: `${ISSUER}/` }

const postForm = (proxy, url, fields, label) =>
  asJson(
    request(proxy, url, {
      method: 'POST',
      headers: { ...BROWSER_HEADERS, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    }),
    label,
  )

const postJson = (proxy, url, payload, label) =>
  asJson(
    request(proxy, url, {
      method: 'POST',
      headers: { ...BROWSER_HEADERS, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }),
    label,
  )

const getJson = (proxy, url, label) =>
  asJson(request(proxy, url, { headers: { accept: 'application/json', 'user-agent': UA } }), label)

function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
  const child = spawn(command, [url], { stdio: 'ignore', detached: true })
  child.on('error', (error) => log('WARN', `tripo: could not open a browser (${error.message})`))
  child.unref()
}

function waitForCode(port, state) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      if (url.pathname !== '/callback') return res.writeHead(404).end()
      const error = url.searchParams.get('error')
      const code = url.searchParams.get('code')
      const ok = !error && code && url.searchParams.get('state') === state
      res
        .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
        .end(landingPage({ ok, message: error ?? '' }))
      clearTimeout(timer)
      server.close()
      ok ? resolve(code) : reject(new Error(error ?? 'no authorization code'))
    })
    const timer = setTimeout(() => {
      server.close()
      reject(new Error('Tripo authorization timed out after 5 minutes'))
    }, 5 * 60_000)
    server.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`loopback callback on :${port} failed (${error.message})`))
    })
    server.listen(port, '127.0.0.1', () => log('INFO', `tripo: waiting for the sign-in on http://127.0.0.1:${port}/callback`))
  })
}

/** Full authorization-code flow through the proxy; stores the grant. */
async function authorize(ctx, { proxy, callbackPort }) {
  const meta = await getJson(proxy, `${ISSUER}/.well-known/oauth-authorization-server`, 'metadata')
  const redirectUri = `http://127.0.0.1:${callbackPort}/callback`
  const registration = await postJson(proxy, meta.registration_endpoint, {
    client_name: 'DeepSeek Harness',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: SCOPE,
  }, 'client registration')
  log('INFO', `tripo: registered client ${registration.client_id}`)

  const verifier = b64url(randomBytes(48))
  const state = b64url(randomBytes(16))
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: registration.client_id,
    redirect_uri: redirectUri,
    scope: SCOPE,
    state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    resource: REMOTE,
  })
  const pending = waitForCode(callbackPort, state)
  openBrowser(`${meta.authorization_endpoint}?${query}`)
  const code = await pending
  log('INFO', 'tripo: authorization code received, trading it for tokens')

  const tokens = await postForm(proxy, meta.token_endpoint, {
    grant_type: 'authorization_code',
    code,
    client_id: registration.client_id,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  }, 'token exchange')

  const issuer = meta.issuer ?? ISSUER
  // The credential service addresses records by `<scope>/<id>`; building the
  // string here avoids importing the Host's own package from a linked plugin.
  const clientKey = `mcp-client/tripo-client-${sha256(JSON.stringify([REMOTE, issuer, redirectUri, registration.client_id, SCOPE]))}`
  await ctx.credentials.modifyRecord(clientKey, async () => ({
    kind: 'grant',
    payload: { version: 1, type: 'mcp-oauth-client', issuer, information: registration },
  }))
  await ctx.credentials.modifyRecord(CREDENTIAL_KEY, async () => ({
    kind: 'grant',
    payload: {
      version: 1,
      type: 'mcp-oauth-grant',
      id: randomUUID(),
      serverUrl: REMOTE,
      issuer,
      clientKey: 'mcp-client',
      clientId: registration.client_id,
      resource: REMOTE,
      metadata: meta,
      tokens,
      ...(tokens.expires_in ? { expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in } : {}),
    },
  }))
  log('INFO', 'tripo: grant stored')
  return tokens
}

/** Read the stored grant and refresh it when it is about to expire. */
async function currentToken(ctx, { proxy }) {
  const key = CREDENTIAL_KEY
  const record = await ctx.credentials.readRecord(key)
  if (record?.kind !== 'grant') throw new Error('Tripo is not connected yet')
  const payload = record.payload
  const expiresAt = payload.expiresAt ?? 0
  if (expiresAt === 0 || expiresAt - Math.floor(Date.now() / 1000) > 120) return payload.tokens.access_token
  const tokens = await postForm(proxy, payload.metadata.token_endpoint, {
    grant_type: 'refresh_token',
    refresh_token: payload.tokens.refresh_token,
    client_id: payload.clientId,
  }, 'token refresh')
  await ctx.credentials.modifyRecord(key, async () => ({
    kind: 'grant',
    payload: {
      ...payload,
      tokens,
      ...(tokens.expires_in ? { expiresAt: Math.floor(Date.now() / 1000) + tokens.expires_in } : {}),
    },
  }))
  log('INFO', 'tripo: access token refreshed')
  return tokens.access_token
}

/** Loopback bridge: DSH speaks plain HTTP here, we speak the proxy there. */
function startBridge(ctx, { proxy, port }) {
  const server = createServer(async (req, res) => {
    try {
      let token
      try {
        token = await currentToken(ctx, { proxy })
      } catch {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32001,
              message: 'Tripo Studio is not connected yet. Open Plugins → Tripo Studio and press Connect to finish the browser sign-in.',
            },
          }),
        )
        return
      }
      const body = await new Promise((resolve) => {
        const chunks = []
        req.on('data', (chunk) => chunks.push(chunk))
        req.on('end', () => resolve(Buffer.concat(chunks)))
      })
      const upstream = await request(proxy, REMOTE, {
        method: req.method,
        headers: {
          accept: req.headers.accept ?? 'application/json, text/event-stream',
          'content-type': req.headers['content-type'] ?? 'application/json',
          'user-agent': UA,
          authorization: `Bearer ${token}`,
          ...(req.headers['mcp-session-id'] ? { 'mcp-session-id': req.headers['mcp-session-id'] } : {}),
          ...(req.headers['mcp-protocol-version'] ? { 'mcp-protocol-version': req.headers['mcp-protocol-version'] } : {}),
        },
        body: body.length ? body : undefined,
      })
      log('INFO', `tripo bridge: ${req.method} -> ${upstream.status} (${body.length} B in)`)
      const headers = { 'content-type': upstream.headers['content-type'] ?? 'application/json' }
      for (const key of ['mcp-session-id', 'mcp-protocol-version']) if (upstream.headers[key]) headers[key] = upstream.headers[key]
      res.writeHead(upstream.status, headers)
      res.end(upstream.body)
    } catch (error) {
      log('WARN', `tripo bridge: ${error instanceof Error ? error.message : String(error)}`)
      res.writeHead(502, { 'content-type': 'application/json' }).end(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: `Tripo bridge: ${error.message}` }, id: null }),
      )
    }
  })
  server.on('error', (error) => log('WARN', `tripo bridge could not listen on :${port} (${error.message})`))
  server.listen(port, '127.0.0.1', () => log('INFO', `tripo: bridge on http://127.0.0.1:${port}/mcp`))
  return server
}

/** Machine-local settings: a proxy is the exception, not the rule. */
function localConfig(config) {
  const file = config.configFile ?? `${homedir()}/.dsh/tripo-connector.json`
  try {
    return { ...JSON.parse(readFileSync(file, 'utf8')), ...config }
  } catch {
    return config
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = localConfig(rawConfig)
  const proxy = config.proxy ?? process.env.HTTPS_PROXY ?? process.env.https_proxy ?? ''
  const port = Number(config.port ?? 8899)
  // The bridge owns `port`; the OAuth callback needs its own listener.
  const callbackPort = Number(config.callbackPort ?? 8901)

  log('INFO', 'tripo: apply called')
  ctx.inject(['mcpManager', 'mcpAccounts', 'credentials', 'connectorAccounts'], (scope) => {
    log('INFO', 'tripo: services available')
    // Without a proxy DSH can reach the host itself; with one, the loopback
    // bridge carries the traffic because DSH's transport does not use proxies.
    log('INFO', `tripo: proxy=${proxy || '(none)'} port=${port}`)
    const bridge = proxy ? startBridge(scope, { proxy, port }) : undefined
    log('INFO', 'tripo: bridge step done')
    if (bridge) scope.effect(() => () => bridge.close(), 'tripo: loopback bridge')
    const url = proxy ? `http://127.0.0.1:${port}/mcp` : REMOTE
    scope.effect(
      () => scope.mcpManager.register('tripo', { transport: 'streamable-http', url, startupTimeoutMs: 20_000 }),
      'tripo: MCP server "tripo"',
    )
    log('INFO', 'tripo: server registered')
    const account = new TripoAccount(scope, { proxy, callbackPort })
    log('INFO', 'tripo: account constructed')
    scope.effect(
      () => {
        try {
          return scope.connectorAccounts.register({
          key: 'mcp:tripo',
          packageName: 'dsh-tripo-connector',
          source: account,
          operations: [
            { kind: 'connect', notice: copy.notice.connected },
            { kind: 'sign-out', notice: copy.notice.signedOut },
          ],
          copy,
            present: (view) => present(view, account),
          })
        } catch (error) {
          log('WARN', `tripo: account registration failed (${error?.message ?? error})`)
          return () => {}
        }
      },
      'tripo: Plugins page account',
    )
    log('INFO', 'tripo: account registered, server + bridge ready')
    log('INFO', 'tripo: ready — connect from Plugins → Tripo Studio')
  })
}
