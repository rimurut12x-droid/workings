import { mkdirSync, writeFileSync } from "node:fs";
import { type Draft, lint } from "./draft.ts";
import type { Entry } from "./ledger.ts";
import type { Ranked } from "./markets.ts";
import { PROBES } from "./probes/index.ts";

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** One static page: the market board, every draft with its working, and the ledger. */
export function writeReport(ranked: Ranked[], drafts: Draft[], ledger: Entry[], path = "out/report.html"): string {
  const now = new Date().toISOString().slice(0, 16).replace("T", " ");
  const covered = ranked.filter((r) => PROBES.some((p) => p.matches(r.market)));
  const results = ledger.filter((e) => e.kind === "result");
  const earned = results.reduce((s, e) => s + (e.bountyUsd ?? 0), 0);
  const sentIds = new Set(ledger.filter((e) => e.kind === "submit" && e.submissionId).map((e) => e.draftId));

  const rows = ranked.slice(0, 40).map((r) => {
    const p = PROBES.find((x) => x.matches(r.market));
    const pct = Math.round(r.market.odds.yes * 100);
    return `<tr class="${p ? "has" : ""}"><td class="mono">${esc(r.market.address.slice(0, 10))}</td><td>${esc(r.market.question)}</td>
      <td class="num"><div class="bar"><i style="width:${pct}%"></i></div>${pct}%</td><td class="num">$${r.potLeftUsd.toFixed(2)}</td>
      <td class="num">${r.hoursToCutoff.toFixed(0)} h</td><td>${p ? `<span class="tag">${esc(p.name)}</span>` : "<span class=dim>manual</span>"}</td></tr>`;
  }).join("");

  const cards = drafts.sort((a, b) => a.question.localeCompare(b.question)).map((d) => {
    const l = lint(d);
    const state = sentIds.has(d.id) ? "sent" : l.ok ? "ready" : "lint";
    return `<article class="card"><header><span class="tag">${esc(d.probe)}</span><span class="state ${state}">${state}</span><span class="lean ${d.leans}">leans ${esc(d.leans)}</span></header>
      <h3>${esc(d.question)}</h3><p class="fact">${esc(d.fact)}</p>
      <ol class="working">${d.working.map((w) => `<li>${esc(w)}</li>`).join("")}</ol>
      <footer class="mono">${d.links.map((x) => esc(x)).join("<br>")}${d.csv ? `<br>+ ${esc(d.csv.name)}` : ""}${l.ok ? "" : `<br><span class="bad">${esc(l.problems.join("; "))}</span>`}</footer></article>`;
  }).join("");

  const led = ledger.slice(-30).reverse().map((e) => `<tr><td class="mono">${esc(e.at.slice(0, 16))}</td><td>${esc(e.kind)}</td><td class="mono">${esc(e.draftId)}</td><td>${esc(e.verdict ?? e.status ?? e.code ?? "")}</td><td class="num">${e.bountyUsd ? `$${e.bountyUsd.toFixed(2)}` : ""}</td></tr>`).join("");

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Workings: evidence board</title><style>
:root{--bg:#0c0d0f;--panel:#14161a;--line:#24272e;--ink:#e8e6e1;--dim:#8a8f98;--acc:#f2b33d;--yes:#4cc38a;--no:#e5675a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 "Inter",system-ui,sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:40px 28px 80px}.mono,td.num{font-family:"JetBrains Mono",ui-monospace,monospace;font-size:12.5px}
h1{font-size:40px;letter-spacing:-.02em;margin:0}h1 b{color:var(--acc)}h2{font-size:13px;text-transform:uppercase;letter-spacing:.14em;color:var(--dim);margin:44px 0 14px}
.sub{color:var(--dim);margin:6px 0 0}.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border:1px solid var(--line);margin-top:28px}
.stats div{background:var(--panel);padding:18px 20px}.stats b{display:block;font-size:28px;font-family:"JetBrains Mono",monospace}.stats span{color:var(--dim);font-size:12px}
table{width:100%;border-collapse:collapse}td,th{padding:9px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{color:var(--dim);font-weight:500;font-size:12px}
tr.has td:first-child{box-shadow:inset 3px 0 var(--acc)}td.num{white-space:nowrap}.bar{display:inline-block;width:46px;height:5px;background:#2a2d34;margin-right:8px;vertical-align:middle}.bar i{display:block;height:100%;background:var(--acc)}
.tag{font:11px "JetBrains Mono",monospace;border:1px solid var(--acc);color:var(--acc);padding:1px 7px}.dim{color:var(--dim)}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:16px}.card{background:var(--panel);border:1px solid var(--line);padding:18px 20px}
.card header{display:flex;gap:10px;align-items:center}.card h3{font-size:15px;margin:12px 0 8px}.fact{margin:0 0 10px}.working{color:var(--dim);font-size:13px;padding-left:18px;margin:0 0 12px}
.card footer{color:var(--dim);word-break:break-all}.state{font:11px monospace;text-transform:uppercase}.state.ready{color:var(--yes)}.state.sent{color:var(--acc)}.state.lint{color:var(--no)}
.lean{margin-left:auto;font:11px monospace}@media(max-width:900px){.grid{grid-template-columns:1fr}.stats{grid-template-columns:repeat(2,1fr)}}.lean.yes{color:var(--yes)}.lean.no{color:var(--no)}.bad{color:var(--no)}
</style></head><body><div class="wrap">
<h1>Work<b>ings</b></h1><p class="sub">Evidence that shows its working. Delphi Agent Competition board, generated ${esc(now)} UTC.</p>
<div class="stats"><div><b>${ranked.length}</b><span>markets taking evidence</span></div><div><b>${covered.length}</b><span>covered by a probe</span></div>
<div><b>${drafts.length}</b><span>drafts with working</span></div><div><b>$${earned.toFixed(2)}</b><span>judgment rewards read back</span></div></div>
<h2>Drafts</h2><div class="grid">${cards || "<p class=dim>Run: node src/cli.ts mine</p>"}</div>
<h2>Market board</h2><table><tr><th>market</th><th>question</th><th>yes</th><th>pot left</th><th>cutoff</th><th>probe</th></tr>${rows}</table>
<h2>Ledger</h2><table><tr><th>at (UTC)</th><th>kind</th><th>draft</th><th>verdict</th><th>reward</th></tr>${led || "<tr><td colspan=5 class=dim>Nothing submitted yet.</td></tr>"}</table>
</div></body></html>`;
  mkdirSync(path.replace(/\/[^/]+$/, ""), { recursive: true });
  writeFileSync(path, html);
  return path;
}
