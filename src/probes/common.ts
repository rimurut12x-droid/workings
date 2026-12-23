import type { Draft, Side } from "../draft.ts";
import type { Market } from "../markets.ts";

export interface Probe {
  name: string;
  /** What the probe reads, for the README and the report. */
  reads: string;
  matches(m: Market): boolean;
  run(m: Market, now: Date): Promise<Draft[]>;
}

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** "Dec 7, 2026" (+ optional "12:00 UTC") -> Date in UTC. */
export function parseQuestionTime(text: string): Date | null {
  const d = text.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2}),? (20\d\d)\b/);
  if (!d) return null;
  const t = text.match(/\b(\d{1,2}):(\d{2}) UTC\b/);
  const hh = t ? Number(t[1]) : 0;
  const mm = t ? Number(t[2]) : 0;
  return new Date(Date.UTC(Number(d[3]), MONTHS[d[1].toLowerCase()], Number(d[2]), hh, mm));
}

export const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
export const day = (d: Date) => d.toISOString().slice(0, 10);
export const round = (x: number, digits = 1) => Number(x.toFixed(digits));

/** Least-squares slope of y over x. */
export function slope(points: { x: number; y: number }[]): number {
  const n = points.length;
  if (n < 2) return 0;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/** Linear interpolation of a time series at time t (ms). Null outside the series. */
export function valueAt(series: { t: number; v: number }[], t: number): number | null {
  const s = [...series].sort((a, b) => a.t - b.t);
  if (!s.length || t < s[0].t || t > s[s.length - 1].t) return null;
  for (let i = 1; i < s.length; i++) {
    if (t <= s[i].t) {
      const a = s[i - 1];
      const b = s[i];
      return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
    }
  }
  return s[s.length - 1].v;
}

export type Comparator = "below" | "above" | "at_least" | "at_most";

/** "below 85 cm", "≥17.5 ft", "5.00 or higher", "at least 50.0%" -> comparator and threshold. */
export function parseThreshold(q: string): { cmp: Comparator; value: number } | null {
  const pats: [RegExp, Comparator][] = [
    [/(?:≥|>=|at least)\s*(\d[\d,]*(?:\.\d+)?)/i, "at_least"],
    [/([\d,]+(?:\.\d+)?)\s*(?:°F\s*)?or higher/i, "at_least"],
    [/(?:>|above|more than)\s*([\d,]+(?:\.\d+)?)/i, "above"],
    [/(?:<|below|under)\s*([\d,]+(?:\.\d+)?)/i, "below"],
    [/(?:≤|<=|at most)\s*([\d,]+(?:\.\d+)?)/i, "at_most"],
  ];
  for (const [re, cmp] of pats) {
    const m = q.match(re);
    if (m) return { cmp, value: Number(m[1].replace(/,/g, "")) };
  }
  return null;
}

export function meets(cmp: Comparator, v: number, threshold: number): boolean {
  if (cmp === "below") return v < threshold;
  if (cmp === "above") return v > threshold;
  if (cmp === "at_least") return v >= threshold;
  return v <= threshold;
}

export const sideFor = (yes: boolean): Side => (yes ? "yes" : "no");

export const cmpWords: Record<Comparator, string> = {
  below: "below",
  above: "above",
  at_least: "at or above",
  at_most: "at or below",
};

export function toCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : String(c))).join(",")).join("\n") + "\n";
}

export function draftId(m: Market, probe: string, key: string): string {
  return `${m.address.slice(0, 10)}-${probe}-${key}`.replace(/[^A-Za-z0-9._-]/g, "_");
}
