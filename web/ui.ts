/**
 * The dashboard page, inlined so the compiled binary needs no asset files.
 *
 * Plain HTML/CSS/JS on one page: it polls the read-only JSON API and renders
 * session metadata. No build step and no framework, matching the CLI's
 * dependency budget.
 */
export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Fang Dashboard</title>
<style>
:root {
  color-scheme: dark;
  --bg: #12100d; --panel: #1c1915; --border: #2c2721; --text: #ece7dd;
  --dim: #9b9287; --accent: #e8a33d; --ok: #4fbf7a; --bad: #e05d5d;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
header { display: flex; align-items: baseline; gap: 12px;
  padding: 14px 20px; border-bottom: 1px solid var(--border); }
h1 { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: .4px; }
h1 b { color: var(--accent); }
.dot { width: 9px; height: 9px; border-radius: 50%; background: var(--dim); display: inline-block; }
.dot.ok { background: var(--ok); } .dot.bad { background: var(--bad); }
main { padding: 20px; max-width: 1100px; margin: 0 auto; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 18px; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; }
.card .label { color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: .8px; }
.card .value { font-size: 20px; margin-top: 4px; }
.toolbar { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; }
input { flex: 1; background: var(--panel); border: 1px solid var(--border); color: var(--text);
  padding: 8px 12px; border-radius: 6px; font: inherit; outline: none; }
input:focus { border-color: var(--accent); }
button { background: var(--panel); border: 1px solid var(--border); color: var(--text);
  padding: 8px 14px; border-radius: 6px; font: inherit; cursor: pointer; }
button:hover { border-color: var(--accent); }
.dim { color: var(--dim); }
table { width: 100%; border-collapse: collapse; background: var(--panel);
  border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
th, td { text-align: left; padding: 8px 12px; border-bottom: 1px solid var(--border);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 340px; }
th { color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: .8px; }
tbody tr { cursor: pointer; }
tbody tr:hover { background: #241f19; }
tbody tr:last-child td { border-bottom: none; }
td.title { color: var(--text); }
#toast { position: fixed; bottom: 18px; left: 50%; transform: translateX(-50%);
  background: var(--panel); border: 1px solid var(--accent); color: var(--text);
  padding: 8px 16px; border-radius: 6px; opacity: 0; transition: opacity .2s;
  pointer-events: none; max-width: 90vw; overflow: hidden; text-overflow: ellipsis; }
#toast.show { opacity: 1; }
</style>
</head>
<body>
<header>
  <h1><b>Fang</b> dashboard</h1>
  <span id="version" class="dim"></span>
  <span class="dim" style="margin-left:auto">local session metadata, read-only</span>
  <span id="dot" class="dot" title="API status"></span>
</header>
<main>
  <section class="cards">
    <div class="card"><div class="label">Sessions</div><div class="value" id="s-sessions">-</div></div>
    <div class="card"><div class="label">Projects</div><div class="value" id="s-projects">-</div></div>
    <div class="card"><div class="label">Total size</div><div class="value" id="s-size">-</div></div>
    <div class="card"><div class="label">Last activity</div><div class="value" id="s-last">-</div></div>
  </section>
  <section class="toolbar">
    <input id="q" placeholder="Filter sessions by title, project, branch or id..." autocomplete="off" />
    <button id="refresh">Refresh</button>
    <span id="count" class="dim"></span>
  </section>
  <table>
    <thead><tr><th>Title</th><th>Project</th><th>Branch</th><th>Updated</th><th>Size</th></tr></thead>
    <tbody id="rows"><tr><td colspan="5" class="dim">Loading...</td></tr></tbody>
  </table>
</main>
<div id="toast"></div>
<script>
const $ = id => document.getElementById(id)
let query = ''
let toastTimer

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}
function formatBytes(n) {
  if (!n) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return (i ? n.toFixed(1) : String(n)) + ' ' + units[i]
}
function formatAgo(ts) {
  if (!ts) return '-'
  const s = Math.max(0, (Date.now() - ts) / 1000)
  if (s < 60) return Math.round(s) + 's ago'
  if (s < 3600) return Math.round(s / 60) + 'm ago'
  if (s < 86400) return Math.round(s / 3600) + 'h ago'
  return Math.round(s / 86400) + 'd ago'
}
function toast(text) {
  const el = $('toast')
  el.textContent = text
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200)
}
function render(payload) {
  $('count').textContent = payload.total + ' session' + (payload.total === 1 ? '' : 's')
  const rows = payload.sessions.map(s =>
    '<tr data-id="' + escapeHtml(s.id) + '">' +
      '<td class="title">' + escapeHtml(s.title) + '</td>' +
      '<td>' + escapeHtml(s.cwd || '-') + '</td>' +
      '<td>' + escapeHtml(s.branch || '-') + '</td>' +
      '<td>' + formatAgo(s.lastModified) + '</td>' +
      '<td>' + formatBytes(s.size) + '</td>' +
    '</tr>').join('')
  $('rows').innerHTML = rows ||
    '<tr><td colspan="5" class="dim">No sessions yet.</td></tr>'
}
async function refresh() {
  try {
    const [health, stats, sessions] = await Promise.all([
      fetch('/api/health').then(r => r.json()),
      fetch('/api/stats').then(r => r.json()),
      fetch('/api/sessions?limit=200' + (query ? '&q=' + encodeURIComponent(query) : '')).then(r => r.json()),
    ])
    $('dot').className = 'dot ok'
    $('version').textContent = 'v' + health.version
    $('s-sessions').textContent = stats.sessions
    $('s-projects').textContent = stats.projects
    $('s-size').textContent = formatBytes(stats.totalBytes)
    $('s-last').textContent = formatAgo(stats.lastActivity)
    render(sessions)
  } catch {
    $('dot').className = 'dot bad'
  }
}
let debounce
$('q').addEventListener('input', event => {
  query = event.target.value
  clearTimeout(debounce)
  debounce = setTimeout(refresh, 150)
})
$('refresh').addEventListener('click', refresh)
$('rows').addEventListener('click', async event => {
  const row = event.target.closest('tr[data-id]')
  if (!row) return
  const command = 'fang --resume ' + row.dataset.id
  try {
    await navigator.clipboard.writeText(command)
    toast('Copied: ' + command)
  } catch {
    toast(command)
  }
})
refresh()
setInterval(refresh, 5000)
</script>
</body>
</html>
`
