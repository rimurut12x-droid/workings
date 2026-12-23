import type { Draft } from "../draft.ts";
import { getText } from "../http.ts";
import type { Market } from "../markets.ts";
import { type Probe, day, draftId, iso, parseThreshold, sideFor, toCsv } from "./common.ts";

// NOAA Space Weather Prediction Center. Reads the 3-day Kp forecast (3-hour bins) and the 27-day
// outlook (daily largest Kp), keeps only the bins whose END time falls inside the market's window,
// and reports the highest forecast value against the line.

const THREE_DAY = "https://services.swpc.noaa.gov/text/3-day-forecast.txt";
const OUTLOOK = "https://services.swpc.noaa.gov/text/27-day-outlook.txt";
const MON: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

export interface Bin { start: Date; end: Date; kp: number }

/** Parse the "NOAA Kp index breakdown" table of the 3-day forecast. */
export function parseThreeDay(text: string): { issued: string; bins: Bin[] } {
  const issued = text.match(/:Issued: (.+)/)?.[1]?.trim() ?? "";
  const year = Number(text.match(/breakdown \w{3} \d{2}-\w{3} \d{2} (\d{4})/)?.[1] ?? new Date().getUTCFullYear());
  const head = text.match(/\n\s+(\w{3} \d{2})\s+(\w{3} \d{2})\s+(\w{3} \d{2})\s*\n/);
  if (!head) return { issued, bins: [] };
  const days = [head[1], head[2], head[3]].map((s) => {
    const [mon, d] = s.split(" ");
    return Date.UTC(year, MON[mon], Number(d));
  });
  const bins: Bin[] = [];
  const re = /^(\d{2})-(\d{2})UT\s+([\d.]+(?:\s+[\d.]+(?:\s*\([^)]*\))?)*)$/gm;
  for (const row of text.matchAll(re)) {
    const startH = Number(row[1]);
    const vals = [...row[3].matchAll(/(\d+\.\d+)/g)].map((v) => Number(v[1]));
    vals.slice(0, 3).forEach((kp, i) => {
      const start = new Date(days[i] + startH * 3_600_000);
      bins.push({ start, end: new Date(start.getTime() + 3 * 3_600_000), kp });
    });
  }
  return { issued, bins };
}

/** Parse the 27-day outlook rows: date, radio flux, Ap, largest Kp. */
export function parseOutlook(text: string): { issued: string; days: { date: Date; kp: number }[] } {
  const issued = text.match(/:Issued: (.+)/)?.[1]?.trim() ?? "";
  const days = [...text.matchAll(/^(\d{4}) (\w{3}) (\d{2})\s+\d+\s+\d+\s+(\d+)\s*$/gm)].map((r) => ({
    date: new Date(Date.UTC(Number(r[1]), MON[r[2]], Number(r[3]))),
    kp: Number(r[4]),
  }));
  return { issued, days };
}

/** "strictly after 2026-12-05T00:00:00Z and at or before 2026-12-10T23:59:00Z" in the criteria. */
export function parseWindow(criteria: string): { after: Date; until: Date } | null {
  const m = criteria.match(/strictly after (\d{4}-\d\d-\d\dT[\d:.]+Z) and at or before (\d{4}-\d\d-\d\dT[\d:.]+Z)/);
  return m ? { after: new Date(m[1]), until: new Date(m[2]) } : null;
}

export const swpc: Probe = {
  name: "swpc",
  reads: "NOAA SWPC 3-day geomagnetic forecast (3-hour Kp bins) and 27-day outlook",
  matches: (m) => /K-index|\bKp\b/i.test(m.question) && m.dataSources.some((s) => s.includes("swpc.noaa.gov")),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const th = parseThreshold(m.question);
    const win = parseWindow(m.resolutionCriteria);
    if (!th || !win) return [];
    const [three, outlook] = await Promise.all([getText(THREE_DAY).then(parseThreeDay), getText(OUTLOOK).then(parseOutlook)]);

    const inWin = (end: Date) => end > win.after && end <= win.until;
    const bins = three.bins.filter((b) => inWin(b.end));
    const excluded = three.bins.filter((b) => b.end.getTime() === win.after.getTime());
    const maxBin = bins.reduce<Bin | null>((a, b) => (!a || b.kp > a.kp ? b : a), null);
    const lastBinEnd = three.bins.length ? three.bins[three.bins.length - 1].end : win.after;
    const outDays = outlook.days.filter((d) => d.date >= lastBinEnd && d.date < win.until);
    const outMax = outDays.reduce((a, d) => Math.max(a, d.kp), 0);
    const anyHit = (maxBin?.kp ?? 0) >= th.value || outMax >= th.value;

    const working = [
      `Window: 3-hour bins whose end time is strictly after ${iso(win.after)} and at or before ${iso(win.until)}.`,
      maxBin
        ? `3-day forecast (issued ${three.issued}) has ${bins.length} bins in the window; the highest is ${maxBin.kp.toFixed(2)} for ${iso(maxBin.start)}-${iso(maxBin.end)}.`
        : `The 3-day forecast (issued ${three.issued}) has no bins inside the window yet.`,
    ];
    for (const b of excluded) {
      working.push(`The ${iso(b.start)}-${iso(b.end)} bin (${b.kp.toFixed(2)}) ends exactly at the window start, so it does not count.`);
    }
    working.push(`27-day outlook (issued ${outlook.issued}) daily largest Kp for the rest of the window: ${outDays.map((d) => `${day(d.date)}=${d.kp}`).join(", ") || "none"}; maximum ${outMax}.`);
    working.push(`Line: ${th.value.toFixed(2)}. Forecast values at or above it inside the window: ${anyHit ? "yes" : "none"}.`);

    const rows: (string | number)[][] = [["product", "start_utc", "end_utc", "kp", "in_window"]];
    for (const b of three.bins) rows.push(["3-day", iso(b.start), iso(b.end), b.kp, inWin(b.end) ? "yes" : "no"]);
    for (const d of outlook.days) rows.push(["27-day daily max", iso(d.date), iso(new Date(d.date.getTime() + 86_400_000)), d.kp, d.date >= win.after && d.date < win.until ? "yes" : "no"]);

    return [{
      id: draftId(m, "swpc", three.issued.replace(/\W+/g, "")),
      marketAddress: m.address,
      question: m.question,
      probe: "swpc",
      createdAt: iso(now),
      leans: sideFor(anyHit),
      headline: `Kp: max forecast in window ${Math.max(maxBin?.kp ?? 0, outMax).toFixed(2)} vs line ${th.value.toFixed(2)}`,
      fact: `NOAA SWPC's 3-day forecast issued ${three.issued} puts the highest 3-hour Kp inside the market window at ${maxBin ? maxBin.kp.toFixed(2) : "n/a"}${maxBin ? ` (${iso(maxBin.start)}-${iso(maxBin.end)})` : ""}, and the 27-day outlook issued ${outlook.issued} gives a daily largest Kp of at most ${outMax} for ${outDays.length ? `${day(outDays[0].date)} to ${day(outDays[outDays.length - 1].date)}` : "the rest of the window"}. ${anyHit ? "At least one" : "No"} forecast value in the window reaches ${th.value.toFixed(2)}.`,
      source: `NOAA SWPC text products 3-day-forecast.txt (issued ${three.issued}) and 27-day-outlook.txt (issued ${outlook.issued}), read ${iso(now)}.`,
      why: `The market resolves Yes only if a 3-hour Kp bin ending inside ${iso(win.after)}-${iso(win.until)} reaches ${th.value.toFixed(2)}; the official forecasts give the expected peak for exactly those bins.`,
      working,
      // Note + 1 link + CSV = 3 items. The CSV carries both products, so one link is enough.
      links: [THREE_DAY],
      csv: { name: `kp-${day(now)}.csv`, body: toCsv(rows) },
      readings: { forecast_max_in_window: maxBin?.kp ?? 0, outlook_max: outMax, line: th.value },
    }];
  },
};
