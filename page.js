/**
 * The page the browser lands on after the sign-in.
 *
 * It is the only part of this connector a person sees, and it is seen exactly
 * once per authorization, so it has to answer three questions before they close
 * the tab: did it work, what do I do now, and can I leave. The wording follows
 * the browser language; the markup carries both so there is no flash of the
 * wrong one before the script runs.
 */
const EN = {
  okTitle: 'Connected',
  okBody: 'Tripo Studio is linked. You can close this tab and go back to DSH.',
  okHint: 'Closing this tab is safe — the sign-in is already saved.',
  badTitle: 'Not connected',
  badBody: 'Tripo Studio did not confirm the sign-in.',
  badHint: 'Close this tab and press Connect again in DSH.',
  foot: 'Tripo Studio · DeepSeek Harness',
}
const ZH = {
  okTitle: '已连接',
  okBody: 'Tripo Studio 已连上。可以关掉这个标签页，回到 DSH。',
  okHint: '关掉标签页是安全的——登录信息已经保存。',
  badTitle: '未连接',
  badBody: 'Tripo Studio 没有确认这次登录。',
  badHint: '关掉这个标签页，回到 DSH 重新点「连接」。',
  foot: 'Tripo Studio · DeepSeek Harness',
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])

export function landingPage({ ok, message = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>${ok ? 'Tripo Studio connected' : 'Tripo Studio — not connected'}</title>
<style>
  :root {
    --bg0: #0e1014; --bg1: #151922; --card: #171b24; --line: #262c39;
    --ink: #eef1f7; --muted: #98a2b6; --ok: #46c48b; --ok-soft: #46c48b22;
    --bad: #f2626b; --bad-soft: #f2626b22; --accent: #ff7a45;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg0: #f4f5f8; --bg1: #eceef3; --card: #ffffff; --line: #e2e5ec;
      --ink: #161a22; --muted: #5d6879; --ok: #17945f; --ok-soft: #17945f18;
      --bad: #c8343f; --bad-soft: #c8343f18;
    }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; display: grid; place-items: center; padding: 24px;
    background: radial-gradient(1200px 600px at 50% -10%, var(--bg1), var(--bg0) 70%);
    color: var(--ink);
    font: 15px/1.55 -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Noto Sans SC', sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: min(420px, 100%); background: var(--card); border: 1px solid var(--line);
    border-radius: 18px; padding: 30px 28px 24px;
    box-shadow: 0 24px 60px -30px #0008, 0 2px 0 #ffffff08 inset;
  }
  .mark {
    width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center;
    margin-bottom: 18px; background: ${ok ? 'var(--ok-soft)' : 'var(--bad-soft)'};
    color: ${ok ? 'var(--ok)' : 'var(--bad)'};
  }
  .mark svg { width: 22px; height: 22px; display: block; }
  h1 { font-size: 19px; line-height: 1.3; margin: 0 0 8px; letter-spacing: -0.01em; }
  p { margin: 0; color: var(--muted); }
  .why {
    margin-top: 14px; padding: 10px 12px; border-radius: 10px;
    border: 1px solid var(--line); background: var(--bg1);
    font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--muted); word-break: break-word;
  }
  .hint {
    margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--line);
    display: flex; gap: 10px; align-items: flex-start; color: var(--muted); font-size: 13px;
  }
  .hint i {
    flex: none; width: 6px; height: 6px; margin-top: 7px; border-radius: 50%;
    background: var(--accent); opacity: .85;
  }
  footer {
    margin-top: 18px; color: var(--muted); font-size: 11.5px; letter-spacing: .04em;
    text-transform: uppercase; opacity: .75;
  }
</style>
</head>
<body>
  <main class="card">
    <div class="mark">${ok
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>'}</div>
    <h1 data-en="${EN.okTitle}" data-zh="${ZH.okTitle}">${ok ? EN.okTitle : EN.badTitle}</h1>
    <p data-en="${esc(ok ? EN.okBody : EN.badBody)}" data-zh="${esc(ok ? ZH.okBody : ZH.badBody)}">${esc(ok ? EN.okBody : EN.badBody)}</p>
    ${message ? `<div class="why">${esc(message)}</div>` : ''}
    <div class="hint"><i></i><span data-en="${esc(ok ? EN.okHint : EN.badHint)}" data-zh="${esc(ok ? ZH.okHint : ZH.badHint)}">${esc(ok ? EN.okHint : EN.badHint)}</span></div>
    <footer>${EN.foot}</footer>
  </main>
  <script>
    if (navigator.language && navigator.language.toLowerCase().startsWith('zh')) {
      for (const node of document.querySelectorAll('[data-zh]')) node.textContent = node.dataset.zh
    }
  </script>
</body>
</html>`
}
