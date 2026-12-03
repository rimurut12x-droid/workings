import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import type { Draft, Side } from "./draft.ts";

// Append-only local record of what was sent where and what came back. It is the agent's memory
// across runs: the side guard and the self-duplicate guard read it before every submission.

export const LEDGER = "state/ledger.jsonl";

export interface Entry {
  at: string;
  kind: "submit" | "result" | "error";
  draftId: string;
  marketAddress: string;
  probe: string;
  leans: Side;
  idempotencyKey?: string;
  submissionId?: string;
  status?: string;
  verdict?: string | null;
  reason?: string | null;
  bountyUsd?: number;
  settlementUpToUsd?: number;
  code?: string;
  message?: string;
}

export function readLedger(file = LEDGER): Entry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry);
}

export function append(e: Entry, file = LEDGER) {
  mkdirSync(file.replace(/\/[^/]+$/, ""), { recursive: true });
  appendFileSync(file, `${JSON.stringify(e)}\n`);
}

/** Submissions that got an id (they used a slot), by draft id. */
export function submitted(entries: Entry[]): Map<string, Entry> {
  const m = new Map<string, Entry>();
  for (const e of entries) if (e.kind === "submit" && e.submissionId) m.set(e.draftId, e);
  return m;
}

export interface GuardResult { ok: boolean; reasons: string[] }

/**
 * Rules from the competition guide that the API does not enforce for you:
 * - never send both sides of one market (settlement value is netted per person per market);
 * - never send the same fact twice (a draft id is market + probe + the fact's key);
 * - one claim per probe per market per 12 hours: a fresh reading of the same feed is rarely a new fact.
 */
export function guard(d: Draft, entries: Entry[], now = new Date()): GuardResult {
  const reasons: string[] = [];
  const mine = entries.filter((e) => e.kind === "submit" && e.submissionId && e.marketAddress.toLowerCase() === d.marketAddress.toLowerCase());
  if (mine.some((e) => e.draftId === d.id)) reasons.push(`draft ${d.id} was already submitted`);
  const opposite = d.leans === "yes" ? "no" : d.leans === "no" ? "yes" : null;
  if (opposite && mine.some((e) => e.leans === opposite)) reasons.push(`this market already has a submission leaning ${opposite}; sending ${d.leans} would net out`);
  const recent = mine.filter((e) => e.probe === d.probe && now.getTime() - Date.parse(e.at) < 12 * 3_600_000);
  if (recent.length) reasons.push(`probe ${d.probe} already submitted on this market at ${recent[0].at} (less than 12 h ago)`);
  if (mine.length >= 3) reasons.push("3 submissions already on this market");
  return { ok: reasons.length === 0, reasons };
}
