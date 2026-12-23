import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import type { Draft } from "../draft.ts";
import { getJson } from "../http.ts";
import type { Market } from "../markets.ts";
import { type Probe, day, draftId, iso, parseQuestionTime, parseThreshold, round, sideFor, toCsv } from "./common.ts";

// Wikipedia article-count markets. Reads the siteinfo statistics the market settles on, keeps its
// own dated readings (state/wiki-<lang>.jsonl) to measure NET growth, and reads the gross number
// of new content pages per day from the Wikimedia Analytics API as context.

const STATE = "state";

interface Snap { at: string; articles: number }

function snapshots(lang: string, now: Date, articles: number): Snap[] {
  if (!existsSync(STATE)) mkdirSync(STATE, { recursive: true });
  const file = `${STATE}/wiki-${lang}.jsonl`;
  appendFileSync(file, `${JSON.stringify({ at: iso(now), articles })}\n`);
  return readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Snap);
}

export const wiki: Probe = {
  name: "wiki",
  reads: "Wikipedia siteinfo article count, own dated readings for net growth, Wikimedia Analytics new pages/day",
  matches: (m) => m.dataSources.some((s) => /wikipedia\.org\/w\/api\.php\?.*siteinfo/.test(s)),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const lang = m.dataSources.map((s) => s.match(/https:\/\/(\w+)\.wikipedia\.org\/w\/api\.php/)?.[1]).find(Boolean) ?? "en";
    const target = parseQuestionTime(m.question);
    const th = parseThreshold(m.question);
    if (!target || !th) return [];
    const api = `https://${lang}.wikipedia.org/w/api.php?action=query&meta=siteinfo&siprop=statistics&format=json`;
    const stats = await getJson<{ query: { statistics: { articles: number } } }>(api);
    const articles = stats.query.statistics.articles;

    const end = new Date(now.getTime() - 86_400_000);
    const start = new Date(end.getTime() - 14 * 86_400_000);
    const fmt = (d: Date) => day(d).replace(/-/g, "");
    const aqs = await getJson<{ items: { results: { timestamp: string; new_pages: number }[] }[] }>(
      `https://wikimedia.org/api/rest_v1/metrics/edited-pages/new/${lang}.wikipedia.org/all-editor-types/content/daily/${fmt(start)}/${fmt(end)}`,
    ).catch(() => null);
    const daily = aqs?.items[0]?.results ?? [];
    const grossPerDay = daily.length ? daily.reduce((s, r) => s + r.new_pages, 0) / daily.length : Number.NaN;

    const snaps = snapshots(lang, now, articles);
    const first = snaps.find((s) => (now.getTime() - Date.parse(s.at)) / 3_600_000 >= 6) ?? null;
    const netPerDay = first ? ((articles - first.articles) / (now.getTime() - Date.parse(first.at))) * 86_400_000 : Number.NaN;

    const daysLeft = (target.getTime() - now.getTime()) / 86_400_000;
    const gap = th.value - articles;
    const needPerDay = gap / daysLeft;
    const projected = Number.isNaN(netPerDay) ? Number.NaN : articles + netPerDay * daysLeft;
    const leans = Number.isNaN(projected) ? sideFor(grossPerDay * 0.6 >= needPerDay) : sideFor(projected >= th.value);

    const working = [
      `Count now: ${articles.toLocaleString("en-US")} at ${iso(now)}. Line: ${th.value.toLocaleString("en-US")} at ${iso(target)}. Gap: ${gap.toLocaleString("en-US")} articles in ${round(daysLeft, 2)} days, so ${round(needPerDay, 0)} net new articles per day are needed.`,
      Number.isNaN(netPerDay)
        ? `Net growth: needs a second reading at least 6 hours apart (this agent stores its readings).`
        : `Net growth measured by this agent: ${first!.articles.toLocaleString("en-US")} at ${first!.at} to ${articles.toLocaleString("en-US")} now = ${round(netPerDay, 0)} per day; carried to the target that gives ${Math.round(projected).toLocaleString("en-US")}.`,
    ];
    if (!Number.isNaN(grossPerDay)) working.push(`Gross new content pages per day (Wikimedia Analytics, ${day(start)} to ${day(end)}): average ${round(grossPerDay, 0)}. Gross creations exceed net growth because of deletions, merges and redirects.`);
    const rows: (string | number)[][] = [["kind", "timestamp_utc", "value"]];
    for (const s of snaps) rows.push(["siteinfo_articles", s.at, s.articles]);
    for (const r of daily) rows.push(["aqs_new_content_pages", r.timestamp, r.new_pages]);

    return [{
      id: draftId(m, "wiki", `${day(now)}T${now.getUTCHours()}`),
      marketAddress: m.address,
      question: m.question,
      probe: "wiki",
      createdAt: iso(now),
      leans,
      headline: `${lang}.wikipedia: ${articles.toLocaleString("en-US")} articles, needs ${round(needPerDay, 0)}/day to reach ${th.value.toLocaleString("en-US")}`,
      fact: `The ${lang}.wikipedia siteinfo API reported ${articles.toLocaleString("en-US")} articles at ${iso(now)}. Reaching ${th.value.toLocaleString("en-US")} by ${iso(target)} takes ${gap.toLocaleString("en-US")} more, ${round(needPerDay, 0)} net per day.${Number.isNaN(netPerDay) ? "" : ` Measured net growth over the last ${round((now.getTime() - Date.parse(first!.at)) / 3_600_000, 1)} hours is ${round(netPerDay, 0)} per day, which projects ${Math.round(projected).toLocaleString("en-US")} at the target time.`}`,
      source: `Wikipedia siteinfo API (the settlement source) read at ${iso(now)}; Wikimedia Analytics API edited-pages/new, ${day(start)} to ${day(end)}.`,
      why: `The market resolves on the siteinfo articles field at ${iso(target)} being at or above ${th.value.toLocaleString("en-US")}; the gap and the growth rate decide it.`,
      working,
      links: [api],
      csv: { name: `wiki-${lang}-${day(now)}.csv`, body: toCsv(rows) },
      readings: { articles, need_per_day: round(needPerDay, 0), net_per_day: Number.isNaN(netPerDay) ? "n/a" : round(netPerDay, 0), gross_per_day: round(grossPerDay, 0) },
    }];
  },
};
