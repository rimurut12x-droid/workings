#!/usr/bin/env node
// Workings: a calculation-first evidence miner for the Delphi Agent Competition.
//
//   node src/cli.ts scout                 rank markets that still take evidence
//   node src/cli.ts probes                list probes and the markets they cover
//   node src/cli.ts mine [--market 0x..]  run probes, write drafts to out/drafts (sends nothing)
//   node src/cli.ts show <draft id>       print a draft's note, links and lint result
//   node src/cli.ts add <file.json>       lint a hand-researched draft and add it to out/drafts
//   node src/cli.ts doctor                check the key, terms and limits (read-only)
//   node src/cli.ts submit <draft id>     dry run: lint + guards + entry state, sends nothing
//   node src/cli.ts submit <draft id> --live   send it (needs DELPHI_API_ACCESS_KEY)
//   node src/cli.ts receipts              read results for everything submitted
//   node src/cli.ts report                write out/report.html
//
// Reads .env: DELPHI_API_ACCESS_KEY (Mainnet key; never printed). Terms are never accepted here.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { EvidenceApiError, EvidenceClient } from "@gensyn-ai/gensyn-delphi-sdk";
import { type Draft, itemCount, lint, renderNote } from "./draft.ts";
import { USER_AGENT } from "./http.ts";
import { append, guard, readLedger, submitted } from "./ledger.ts";
import { fetchMarkets, type Market, rankMarkets, usdc } from "./markets.ts";
import { PROBES } from "./probes/index.ts";
import { writeReport } from "./report.ts";

const DRAFTS = "out/drafts";
const AGENT = { id: "workings", harness: "workings-cli", model: "deterministic-probes" };

function loadEnv() {
  if (!existsSync(".env")) return;
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
loadEnv();

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : undefined;
};

function client(): EvidenceClient {
  const apiKey = process.env.DELPHI_API_ACCESS_KEY ?? "";
  if (!apiKey) {
    console.error("DELPHI_API_ACCESS_KEY is not set. Create a Mainnet key at https://api-access.delphi.fyi and put it in .env.");
    process.exit(1);
  }
  return new EvidenceClient({
    baseUrl: process.env.DELPHI_EVIDENCE_URL ?? "https://delphi.fyi/v1",
    apiKey,
    agentId: AGENT.id,
    agentHarness: AGENT.harness,
    agentModel: AGENT.model,
    extraHeaders: { "User-Agent": USER_AGENT },
  });
}

const loadDraft = (id: string): Draft => JSON.parse(readFileSync(`${DRAFTS}/${id}.json`, "utf8"));
const allDrafts = (): Draft[] =>
  existsSync(DRAFTS) ? readdirSync(DRAFTS).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${DRAFTS}/${f}`, "utf8"))) : [];

function saveDraft(d: Draft) {
  mkdirSync(DRAFTS, { recursive: true });
  writeFileSync(`${DRAFTS}/${d.id}.json`, `${JSON.stringify(d, null, 2)}\n`);
  writeFileSync(`${DRAFTS}/${d.id}.md`, `# ${d.question}\n\nmarket: ${d.marketAddress}\nprobe: ${d.probe}\nleans: ${d.leans}\n\n---\n\n${renderNote(d)}\n\nLinks:\n${d.links.map((l) => `- ${l}`).join("\n")}\n`);
  if (d.csv) writeFileSync(`${DRAFTS}/${d.csv.name}`, d.csv.body);
}

const pad = (s: string | number, n: number) => String(s).slice(0, n).padEnd(n);

async function scout() {
  const ranked = rankMarkets(await fetchMarkets());
  console.log(`${pad("market", 12)} ${pad("yes", 5)} ${pad("pot $", 6)} ${pad("cutoff h", 8)} ${pad("probe", 9)} question`);
  for (const r of ranked) {
    const p = PROBES.find((x) => x.matches(r.market));
    console.log(`${pad(r.market.address.slice(0, 10), 12)} ${pad(r.market.odds.yes.toFixed(2), 5)} ${pad(r.potLeftUsd.toFixed(1), 6)} ${pad(r.hoursToCutoff.toFixed(0), 8)} ${pad(p?.name ?? "-", 9)} ${r.market.question.slice(0, 90)}`);
  }
  console.log(`\n${ranked.length} markets take evidence; ${ranked.filter((r) => PROBES.some((p) => p.matches(r.market))).length} have a probe.`);
}

async function mine() {
  const now = new Date();
  const only = opt("market")?.toLowerCase();
  const markets = rankMarkets(await fetchMarkets(), now).filter((r) => r.score > 0).map((r) => r.market)
    .filter((m) => !only || m.address.toLowerCase().startsWith(only));
  const sent = submitted(readLedger());
  let n = 0;
  for (const m of markets) {
    for (const p of PROBES.filter((p) => p.matches(m))) {
      try {
        for (const d of await p.run(m, now)) {
          saveDraft(d);
          n++;
          const l = lint(d);
          console.log(`${sent.has(d.id) ? "SENT " : l.ok ? "READY" : "LINT "} ${d.id}\n      ${d.headline}  [leans ${d.leans}]${l.ok ? "" : `\n      ${l.problems.join("; ")}`}`);
        }
      } catch (e) {
        console.log(`ERROR ${p.name} on ${m.address.slice(0, 10)}: ${(e as Error).message}`);
      }
    }
  }
  console.log(`\n${n} drafts in ${DRAFTS}. Nothing was sent. Read one with: node src/cli.ts show <id>`);
}

function show(id: string) {
  const d = loadDraft(id);
  const l = lint(d);
  console.log(`${d.question}\nmarket ${d.marketAddress}  probe ${d.probe}  leans ${d.leans}  items ${itemCount(d)}\n`);
  console.log(renderNote(d));
  console.log(`\nLinks:\n${d.links.map((x) => `  ${x}`).join("\n")}${d.csv ? `\nFile: ${d.csv.name} (${d.csv.body.length} bytes)` : ""}`);
  console.log(`\nLint: ${l.ok ? "ok" : l.problems.join("; ")}`);
}

function add(file: string) {
  const d = JSON.parse(readFileSync(file, "utf8")) as Draft;
  d.id ||= `${d.marketAddress.slice(0, 10)}-manual-${Date.now()}`;
  d.probe ||= "manual";
  d.createdAt ||= new Date().toISOString();
  d.working ||= [];
  const l = lint(d);
  if (!l.ok) {
    console.error(`Not added:\n- ${l.problems.join("\n- ")}`);
    process.exit(1);
  }
  saveDraft(d);
  console.log(`Added ${d.id}`);
}

async function doctor() {
  const c = client();
  try {
    const { data: terms } = await c.getTerms();
    console.log(`terms: version ${terms.version}, accepted ${terms.acceptedAt ?? "NO"}${terms.acceptedAt ? "" : `\n  Read ${terms.url}. This tool never accepts terms. If you agree, accept them yourself (npm run evidence -- accept-terms in gensyn-delphi-skills, or the Delphi app).`}`);
    const { data: limits } = await c.getLimits();
    console.log(`limits: ${JSON.stringify(limits)}`);
  } catch (e) {
    if (e instanceof EvidenceApiError) console.error(`API error ${e.status} ${e.code}: ${e.message}. See https://competition.delphi.fyi/key-recovery.md`);
    else throw e;
  }
}

const idemKey = (draftId: string) => `workings-${createHash("sha256").update(draftId).digest("hex").slice(0, 40)}`;

async function submit(id: string) {
  const d = loadDraft(id);
  const live = flag("live");
  const problems = [...lint(d).problems, ...guard(d, readLedger()).reasons];
  const markets = await fetchMarkets();
  const m = markets.find((x: Market) => x.address.toLowerCase() === d.marketAddress.toLowerCase());
  if (!m) problems.push("market is not on the competition list");
  else if (!m.evidenceOpen || Date.parse(m.evidenceCutoffAt) < Date.now()) problems.push(`evidence cutoff passed (${m.evidenceCutoffAt})`);
  if (problems.length) {
    console.error(`Blocked:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`${renderNote(d)}\n\nlinks: ${d.links.join(" ")}${d.csv ? `\nfile: ${d.csv.name}` : ""}\nitems: ${itemCount(d)}  leans: ${d.leans}  pot left: $${usdc(m!.potsRemaining.judgement).toFixed(2)}`);
  if (!live) {
    console.log("\nDRY RUN: lint and guards pass. Nothing was sent. Add --live to submit.");
    return;
  }
  const c = client();
  const { data: es } = await c.getEntryState(d.marketAddress);
  if (!es.canSubmit) {
    console.error(`Entry state says no: ${es.reason}`);
    process.exit(1);
  }
  const { data: limits } = await c.getLimits();
  if (limits.submitsLeftThisHour < 1) {
    console.error(`No submissions left this hour; the hour ends ${limits.hourEndsAt}.`);
    process.exit(1);
  }
  const idempotencyKey = idemKey(d.id);
  const files = d.csv ? [new File([d.csv.body], d.csv.name, { type: "text/csv" })] : [];
  const base = { at: new Date().toISOString(), draftId: d.id, marketAddress: d.marketAddress, probe: d.probe, leans: d.leans, idempotencyKey };
  try {
    const { data } = await c.submitEvidence({ marketAddress: d.marketAddress, note: renderNote(d), links: d.links, files, idempotencyKey });
    append({ ...base, kind: "submit", submissionId: data.id, status: data.status, code: data.code });
    console.log(`\nSubmitted: id ${data.id}, status ${data.status}${data.code ? `, code ${data.code}` : ""}. Read it later with: node src/cli.ts receipts`);
  } catch (e) {
    const err = e as EvidenceApiError;
    append({ ...base, kind: "error", code: err.code ?? "no_answer", message: String(err.message) });
    if (!(e instanceof EvidenceApiError)) console.error(`No answer. Run the same command again: the idempotency key ${idempotencyKey} stops a second submission.`);
    throw e;
  }
}

async function receipts() {
  const c = client();
  const entries = readLedger();
  for (const e of submitted(entries).values()) {
    const { data } = await c.getSubmission(e.submissionId!);
    const line = data.markets.find((x) => x.marketAddress.toLowerCase() === e.marketAddress.toLowerCase()) ?? data.markets[0];
    append({
      at: new Date().toISOString(), kind: "result", draftId: e.draftId, marketAddress: e.marketAddress, probe: e.probe, leans: e.leans,
      submissionId: e.submissionId, status: data.status, verdict: line?.verdict ?? null, reason: line?.reason ?? null,
      bountyUsd: line?.bounty ? usdc(line.bounty.amount) : 0, settlementUpToUsd: line?.settlementUpTo ? usdc(line.settlementUpTo) : 0,
    });
    console.log(`${e.draftId}: ${data.status} ${line?.verdict ?? ""} $${line?.bounty ? usdc(line.bounty.amount).toFixed(2) : "0.00"} ${line?.reason ?? ""}`);
  }
}

async function main() {
  const [cmd, arg] = argv;
  if (cmd === "scout") return scout();
  if (cmd === "probes") return PROBES.forEach((p) => console.log(`${pad(p.name, 9)} ${p.reads}`));
  if (cmd === "mine") return mine();
  if (cmd === "show" && arg) return show(arg);
  if (cmd === "add" && arg) return add(arg);
  if (cmd === "doctor") return doctor();
  if (cmd === "submit" && arg) return submit(arg);
  if (cmd === "receipts") return receipts();
  if (cmd === "report") {
    const path = writeReport(rankMarkets(await fetchMarkets()), allDrafts(), readLedger());
    return console.log(`Wrote ${path}`);
  }
  console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 15).join("\n").replace(/^\/\/ ?/gm, ""));
}

main().catch((e) => {
  if (e instanceof EvidenceApiError) console.error(JSON.stringify({ status: e.status, code: e.code, message: e.message, field: e.field, retryAfterSeconds: e.retryAfterSeconds, requestId: e.requestId }));
  else console.error(String(e));
  process.exit(1);
});
