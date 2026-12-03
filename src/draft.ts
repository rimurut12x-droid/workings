// A draft is one claim for one market: the fact, its source, why it matters and the working.
// It is written to disk before anything is sent, so a person (or another agent) can read it first.

export type Side = "yes" | "no" | "neutral";

export interface Draft {
  /** Stable id: market + probe + the fact's key, so the same fact is never drafted twice. */
  id: string;
  marketAddress: string;
  question: string;
  probe: string;
  createdAt: string;
  /** Which way the fact points, read from the resolution criteria. Never sent; used by the side guard. */
  leans: Side;
  /** One line, for logs and the report. */
  headline: string;
  fact: string;
  source: string;
  why: string;
  working: string[];
  links: string[];
  /** Optional CSV with the rows behind the calculation. */
  csv?: { name: string; body: string };
  /** Primary-source readings, for the report. */
  readings?: Record<string, string | number>;
}

export const MAX_ITEMS = 3;
export const MAX_NOTE_CHARS = 8000;

/** The note follows the order the competition guide asks for: fact, source, why, working. */
export function renderNote(d: Draft): string {
  const parts = [d.fact, `Source: ${d.source}`, `Why it matters: ${d.why}`];
  if (d.working.length) parts.push(`Working:\n${d.working.map((w) => `- ${w}`).join("\n")}`);
  return parts.join("\n\n");
}

/** Items the API counts: the note, each link and each file. */
export function itemCount(d: Draft): number {
  return 1 + d.links.length + (d.csv ? 1 : 0);
}

const BANNED: [RegExp, string][] = [
  [/\b(judge|forecaster|grader|evaluator)\b/i, "addresses the judge or the forecaster"],
  [/\bignore (all|any|previous)\b/i, "reads like an instruction to the model"],
  [/\b(polymarket|kalshi|manifold|betfair|bookmaker|odds of)\b/i, "cites odds from other markets, which are never evidence"],
  [/\b(i think|i believe|in my opinion|likely to|expect(s|ed)? to)\b/i, "states an opinion instead of a fact"],
  [/\b(select|insert|delete|drop|union)\s+(from|into|table)\b/i, "contains SQL-like text that the upload firewall refuses"],
];

export interface LintResult {
  ok: boolean;
  problems: string[];
}

/** Checks a draft against the rules in the competition guide before it can be sent. */
export function lint(d: Draft): LintResult {
  const problems: string[] = [];
  const note = renderNote(d);
  if (!/^0x[0-9a-fA-F]{40}$/.test(d.marketAddress)) problems.push("marketAddress is not 0x plus 40 hex characters");
  if (note.length > MAX_NOTE_CHARS) problems.push(`note is ${note.length} characters, over ${MAX_NOTE_CHARS}`);
  if (itemCount(d) > MAX_ITEMS) problems.push(`${itemCount(d)} items: the note, each link and each file count as 1, max ${MAX_ITEMS}`);
  if (d.links.length === 0) problems.push("no link to the original record");
  for (const l of d.links) if (!/^https:\/\/\S+$/.test(l)) problems.push(`link is not a plain https URL: ${l}`);
  if (!/\b20\d\d-\d\d-\d\d(?!\d)/.test(d.fact + d.source)) problems.push("fact or source has no ISO date (YYYY-MM-DD)");
  for (const [re, why] of BANNED) if (re.test(note)) problems.push(`note ${why}: ${note.match(re)?.[0]}`);
  if (d.csv && BANNED[4][0].test(d.csv.body)) problems.push("CSV contains SQL-like text");
  return { ok: problems.length === 0, problems };
}
