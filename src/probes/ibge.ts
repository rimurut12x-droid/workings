import type { Draft } from "../draft.ts";
import { getJson } from "../http.ts";
import type { Market } from "../markets.ts";
import { type Probe, draftId, iso, parseThreshold, round, sideFor, toCsv } from "./common.ts";

// Brazil IPCA monthly-change markets. IBGE publishes IPCA-15 (prices collected roughly from the
// 16th of the previous month to the 15th of the reference month) about two weeks before the full
// IPCA for the same month. Reads both series from IBGE's SIDRA API and works out how often the
// full IPCA has come in far enough above (or below) its IPCA-15 to cross the market's line.

const SIDRA = "https://apisidra.ibge.gov.br/values";
const IPCA = `${SIDRA}/t/7060/n1/all/v/63/p/last%2036/c315/7169`;
const IPCA15 = `${SIDRA}/t/7062/n1/all/v/355/p/last%2036/c315/7169`;

interface Row { D3C: string; V: string }
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (p: string) => `${MONTHS[Number(p.slice(4)) - 1]} ${p.slice(0, 4)}`;

export const ibge: Probe = {
  name: "ibge",
  reads: "IBGE SIDRA API: IPCA and IPCA-15 monthly changes (tables 7060 and 7062)",
  matches: (m) => /\bIPCA\b/.test(m.question) && /monthly change/i.test(m.question),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const th = parseThreshold(m.question.replace(/\(2 decimals\)/, ""));
    const ref = m.question.match(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* (20\d\d) IPCA/);
    if (!th || !ref) return [];
    const period = `${ref[2]}${String(MONTHS.indexOf(ref[1]) + 1).padStart(2, "0")}`;
    const [ipca, ip15] = await Promise.all([getJson<Row[]>(IPCA), getJson<Row[]>(IPCA15)]);
    const full = new Map(ipca.slice(1).map((r) => [r.D3C, Number(r.V)]));
    const mid = new Map(ip15.slice(1).map((r) => [r.D3C, Number(r.V)]));
    if (full.has(period)) return [];
    const anchor = mid.get(period);
    if (anchor === undefined) return [];

    const pairs = [...full.keys()].filter((p) => mid.has(p)).sort((a, b) => a.localeCompare(b)).map((p) => ({ p, ipca: full.get(p)!, ip15: mid.get(p)!, diff: round(full.get(p)! - mid.get(p)!, 2) }));
    const need = round(th.value - anchor, 2);
    const hits = pairs.filter((x) => x.diff >= need);
    const lastFull = [...full.keys()].sort((a, b) => a.localeCompare(b)).pop()!;
    const rows: (string | number)[][] = [["month", "ipca_15_pct", "ipca_pct", "ipca_minus_ipca15"]];
    for (const x of pairs) rows.push([x.p, x.ip15, x.ipca, x.diff]);

    return [{
      id: draftId(m, "ibge", `${period}-${pairs.length}`),
      marketAddress: m.address,
      question: m.question,
      probe: "ibge",
      createdAt: iso(now),
      leans: sideFor(hits.length * 2 > pairs.length),
      headline: `IPCA ${label(period)}: IPCA-15 ${anchor}%, needs +${need} pp; ${hits.length}/${pairs.length} past months did that`,
      fact: `IBGE's IPCA-15 for ${label(period)} is ${anchor.toFixed(2)}% (SIDRA table 7062, read ${iso(now)}). For the full ${label(period)} IPCA to reach ${th.value.toFixed(2)}%, it must come in at least ${need.toFixed(2)} percentage points above its own IPCA-15. In the last ${pairs.length} months with both series published (to ${label(lastFull)}), that happened ${hits.length} time${hits.length === 1 ? "" : "s"}.`,
      source: `IBGE SIDRA API, tables 7062 (IPCA-15, variable 355) and 7060 (IPCA, variable 63), national index, read ${iso(now)}.`,
      why: `The market resolves on the full ${label(period)} IPCA monthly change being at or above ${th.value.toFixed(2)}%. IPCA-15 for the same month is already published and shares most of the collection window, so the historical gap between the two sets how far the full index can move.`,
      working: [
        `Line ${th.value.toFixed(2)}% minus IPCA-15 ${anchor.toFixed(2)}% = ${need.toFixed(2)} pp needed.`,
        `IPCA minus IPCA-15, same month: ${pairs.map((x) => `${x.p.slice(2)}:${x.diff >= 0 ? "+" : ""}${x.diff.toFixed(2)}`).join(", ")}.`,
        `Months with a gap of ${need.toFixed(2)} pp or more: ${hits.map((x) => label(x.p)).join(", ") || "none"} (${hits.length} of ${pairs.length}).`,
        `Latest full IPCA: ${label(lastFull)} ${full.get(lastFull)!.toFixed(2)}%.`,
      ],
      links: [IPCA15],
      csv: { name: `ipca-vs-ipca15-${period}.csv`, body: toCsv(rows) },
      readings: { ipca15: anchor, needed_gap: need, past_hits: `${hits.length}/${pairs.length}` },
    }];
  },
};
