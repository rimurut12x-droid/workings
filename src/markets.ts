import { getJson } from "./http.ts";

export const MARKETS_URL = "https://competition.delphi.fyi/markets.json";

export interface Market {
  address: string;
  question: string;
  delphiUrl: string;
  category: string;
  status: string;
  odds: { yes: number; no: number };
  closesAt: string;
  evidenceCutoffAt: string;
  evidenceOpen: boolean;
  pots: { judgement: string; settlement: string };
  potsRemaining: { judgement: string; settlement: string };
  listedAt: string | null;
  resolutionCriteria: string;
  dataSources: string[];
  settled: unknown;
}

export async function fetchMarkets(): Promise<Market[]> {
  return getJson<Market[]>(MARKETS_URL);
}

/** USDC.e has 6 decimals. */
export const usdc = (baseUnits: string | number) => Number(baseUnits) / 1e6;

export interface Ranked {
  market: Market;
  hoursToCutoff: number;
  /** 1 at 50/50, 0 at 0% or 100%: there is little to earn where the answer is nearly settled. */
  uncertainty: number;
  potLeftUsd: number;
  score: number;
}

/**
 * Rank markets that still take evidence. The score is the judgment pot that is left, weighted by
 * how uncertain the market still is, and zero when the cutoff is too close to research and submit.
 */
export function rankMarkets(markets: Market[], now = new Date(), minHours = 2): Ranked[] {
  return markets
    .filter((m) => m.evidenceOpen)
    .map((m) => {
      const hoursToCutoff = (Date.parse(m.evidenceCutoffAt) - now.getTime()) / 3_600_000;
      const p = m.odds.yes;
      const uncertainty = 1 - Math.abs(p - 0.5) * 2;
      const potLeftUsd = usdc(m.potsRemaining.judgement);
      const score = hoursToCutoff < minHours ? 0 : potLeftUsd * (0.25 + 0.75 * uncertainty);
      return { market: m, hoursToCutoff, uncertainty, potLeftUsd, score };
    })
    .sort((a, b) => b.score - a.score);
}
