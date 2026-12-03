import type { Draft } from "../draft.ts";
import { getJson } from "../http.ts";
import type { Market } from "../markets.ts";
import {
  type Probe, cmpWords, day, draftId, iso, meets, parseQuestionTime, parseThreshold, round, sideFor, slope, toCsv, valueAt,
} from "./common.ts";

// US river gauges (NOAA National Water Prediction Service). Reads the observed stage and the
// official river forecast issued by the NWS forecast office, and works out the stage at the
// market's target time.

const API = "https://api.water.noaa.gov/nwps/v1/gauges";

interface Point { validTime: string; primary: number }
interface Series { issuedTime: string; wfo?: string; primaryUnits: string; data: Point[] }

export const nwps: Probe = {
  name: "nwps",
  reads: "NOAA NWPS observed river stage and the official NWS river forecast",
  matches: (m) => m.dataSources.some((s) => /water\.noaa\.gov\/gauges\/[a-z0-9]+/i.test(s)),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const lid = m.dataSources.map((s) => s.match(/gauges\/([a-z0-9]+)/i)?.[1]).find(Boolean)!.toLowerCase();
    const target = parseQuestionTime(m.question);
    const th = parseThreshold(m.question);
    if (!target || !th) return [];

    const [gauge, sf] = await Promise.all([
      getJson<{ name: string }>(`${API}/${lid}`),
      getJson<{ observed: Series; forecast: Series }>(`${API}/${lid}/stageflow`),
    ]);
    const unit = sf.observed.primaryUnits || "ft";
    const obs = sf.observed.data.filter((p) => p.primary > -900).map((p) => ({ t: Date.parse(p.validTime), v: p.primary }));
    const fc = (sf.forecast?.data ?? []).filter((p) => p.primary > -900).map((p) => ({ t: Date.parse(p.validTime), v: p.primary }));
    if (!obs.length) return [];
    const last = obs[obs.length - 1];
    const perDay = slope(obs.filter((p) => p.t >= last.t - 24 * 3_600_000).map((p) => ({ x: p.t / 86_400_000, y: p.v })));
    const fcAt = valueAt(fc, target.getTime());
    const hours = (target.getTime() - last.t) / 3_600_000;
    const trendAt = last.v + (perDay / 24) * hours;
    const basis = fcAt ?? trendAt;
    const needed = ((th.value - last.v) / hours) * 24;

    const working = [
      `Latest observed stage ${last.v} ${unit} at ${iso(new Date(last.t))}; last-24-hour trend ${round(perDay, 2)} ${unit}/day.`,
      `To be ${cmpWords[th.cmp]} ${th.value} ${unit} at ${iso(target)} the river must move ${round(needed, 2)} ${unit}/day on average over the next ${round(hours)} h.`,
    ];
    if (fcAt !== null) {
      const fcMin = Math.min(...fc.filter((p) => p.t <= target.getTime()).map((p) => p.v));
      working.push(`NWS ${sf.forecast.wfo ?? ""} river forecast issued ${sf.forecast.issuedTime}: ${round(fcAt, 2)} ${unit} at ${iso(target)} (interpolated between 6-hourly points); lowest forecast point before the target ${fcMin} ${unit}.`);
    } else {
      working.push(`The current trend carried to ${iso(target)} gives ${round(trendAt, 2)} ${unit}.`);
    }
    const rows: (string | number)[][] = [["series", "valid_time_utc", `stage_${unit}`]];
    for (const p of obs.filter((p) => p.t >= last.t - 72 * 3_600_000)) rows.push(["observed", iso(new Date(p.t)), p.v]);
    for (const p of fc) rows.push([`nws_forecast_${sf.forecast.issuedTime}`, iso(new Date(p.t)), p.v]);

    const fact = fcAt !== null
      ? `The official NWS river forecast for ${gauge.name} (${lid.toUpperCase()}), issued ${sf.forecast.issuedTime}, gives ${round(fcAt, 2)} ${unit} for ${iso(target)}: ${round(Math.abs(fcAt - th.value), 2)} ${unit} ${fcAt >= th.value ? "above" : "below"} the market's ${th.value} ${unit} line. The latest observed stage is ${last.v} ${unit} (${iso(new Date(last.t))}).`
      : `${gauge.name} (${lid.toUpperCase()}) read ${last.v} ${unit} at ${iso(new Date(last.t))}, moving ${round(perDay, 2)} ${unit}/day; that trend gives ${round(trendAt, 2)} ${unit} at ${iso(target)}.`;

    return [{
      id: draftId(m, "nwps", `${sf.forecast?.issuedTime ?? day(now)}`),
      marketAddress: m.address,
      question: m.question,
      probe: "nwps",
      createdAt: iso(now),
      leans: sideFor(meets(th.cmp, basis, th.value)),
      headline: `${lid.toUpperCase()}: ${last.v} ${unit} now, ${round(basis, 2)} ${unit} at target (line ${th.value})`,
      fact,
      source: `NOAA National Water Prediction Service API, gauge ${lid.toUpperCase()} stageflow (observed + official forecast), read ${iso(now)}.`,
      why: `The market settles on the ${lid.toUpperCase()} stage at ${iso(target)} being ${cmpWords[th.cmp]} ${th.value} ${unit}; the official forecast for that hour bears directly on it.`,
      working,
      links: [`https://water.noaa.gov/gauges/${lid}`],
      csv: { name: `${lid}-${day(now)}.csv`, body: toCsv(rows) },
      readings: { latest: last.v, forecast_at_target: fcAt === null ? "n/a" : round(fcAt, 2), threshold: th.value },
    }];
  },
};
