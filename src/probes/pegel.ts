import type { Draft } from "../draft.ts";
import { getJson } from "../http.ts";
import type { Market } from "../markets.ts";
import {
  type Probe, cmpWords, day, draftId, iso, meets, parseQuestionTime, parseThreshold, round, sideFor, slope, toCsv, valueAt,
} from "./common.ts";

// German federal waterways gauges (WSV PEGELONLINE). Reads the observed water level (W) and the
// official WSV water-level forecast and estimate (WV), then works out where the gauge is on the
// market's target time and how fast it has to move to cross the line.

const API = "https://pegelonline.wsv.de/webservices/rest-api/v2/stations";

interface Measurement { timestamp: string; value: number; type?: string; initialized?: string }

export const pegel: Probe = {
  name: "pegel",
  reads: "WSV PEGELONLINE gauge readings and the official WSV water-level forecast (Rhine, Elbe, Danube…)",
  matches: (m) => m.dataSources.some((s) => /pegelonline\.wsv\.de\/webservices\/rest-api\/v2\/stations\/[0-9a-f-]{36}/.test(s)),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const uuid = m.dataSources.map((s) => s.match(/stations\/([0-9a-f-]{36})/)?.[1]).find(Boolean)!;
    const target = parseQuestionTime(m.question);
    const th = parseThreshold(m.question);
    if (!target || !th) return [];

    const [station, observed, forecast] = await Promise.all([
      getJson<{ longname: string; water: { longname: string } }>(`${API}/${uuid}.json`),
      getJson<Measurement[]>(`${API}/${uuid}/W/measurements.json?start=P3D`),
      getJson<Measurement[]>(`${API}/${uuid}/WV/measurements.json`).catch(() => [] as Measurement[]),
    ]);
    if (!observed.length) return [];

    const obs = observed.map((x) => ({ t: Date.parse(x.timestamp), v: x.value }));
    const last = obs[obs.length - 1];
    const lastAt = new Date(last.t);
    const dayAgo = valueAt(obs, last.t - 24 * 3_600_000);
    const recent = obs.filter((p) => p.t >= last.t - 24 * 3_600_000).map((p) => ({ x: p.t / 3_600_000, y: p.v }));
    const perHour = slope(recent);
    const hoursToTarget = (target.getTime() - last.t) / 3_600_000;
    const trendAtTarget = last.v + perHour * hoursToTarget;
    const neededPerDay = ((th.value - last.v) / hoursToTarget) * 24;

    const fc = forecast.map((x) => ({ t: Date.parse(x.timestamp), v: x.value, type: x.type ?? "forecast", init: x.initialized ?? "" }));
    const fcEnd = fc.length ? fc[fc.length - 1] : null;
    let fcAtTarget = valueAt(fc, target.getTime());
    let fcNote = "";
    if (fcAtTarget === null && fcEnd && fc.length >= 6) {
      // Extend the official series with its own last-12-hour slope when it ends before the target.
      const tail = fc.filter((p) => p.t >= fcEnd.t - 12 * 3_600_000).map((p) => ({ x: p.t / 3_600_000, y: p.v }));
      const s = slope(tail);
      const extraH = (target.getTime() - fcEnd.t) / 3_600_000;
      if (extraH > 0 && extraH < 24) {
        fcAtTarget = fcEnd.v + s * extraH;
        fcNote = ` (the WSV series ends ${iso(new Date(fcEnd.t))} at ${fcEnd.v} cm; extended ${round(extraH)} h at its own last-12-hour slope of ${round(s * 24)} cm/day)`;
      }
    }

    const title = (x: string) => x.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    const gauge = `${title(station.water.longname)} at ${title(station.longname)}`;
    const fcInit = fc[0]?.init ? iso(new Date(Date.parse(fc[0].init))) : "";
    const basis = fcAtTarget ?? trendAtTarget;
    const lean = sideFor(meets(th.cmp, basis, th.value));
    const rows: (string | number)[][] = [["series", "timestamp_utc", "value_cm"]];
    for (const p of obs.filter((_, i) => i % 4 === 0 || i === obs.length - 1)) rows.push(["observed_W", iso(new Date(p.t)), p.v]);
    for (const p of fc) rows.push([`wsv_${p.type}`, iso(new Date(p.t)), p.v]);

    const working = [
      `Latest reading ${last.v} cm at ${iso(lastAt)}${dayAgo !== null ? `; 24 hours earlier ${round(dayAgo)} cm (change ${round(last.v - dayAgo)} cm/day)` : ""}.`,
      `Least-squares trend over the last 24 hours: ${round(perHour * 24)} cm/day. Carried ${round(hoursToTarget)} h to ${iso(target)} it gives ${round(trendAtTarget)} cm.`,
      `To end ${cmpWords[th.cmp]} ${th.value} cm the gauge must move ${round(neededPerDay)} cm/day on average from the latest reading.`,
    ];
    if (fcAtTarget !== null) working.push(`WSV forecast/estimate issued ${fcInit} puts the gauge at ${round(fcAtTarget)} cm at ${iso(target)}${fcNote}.`);

    const fact = fcAtTarget !== null
      ? `The official WSV water-level forecast for ${gauge}, issued ${fcInit}, gives ${round(fcAtTarget)} cm for ${iso(target)}, ${meets(th.cmp, fcAtTarget, th.value) ? "" : "not "}${cmpWords[th.cmp]} the market's ${th.value} cm line. The gauge read ${last.v} cm at ${iso(lastAt)} and has moved ${round(perHour * 24)} cm/day over the last 24 hours.`
      : `${gauge} read ${last.v} cm at ${iso(lastAt)} and has moved ${round(perHour * 24)} cm/day over the last 24 hours; that trend gives ${round(trendAtTarget)} cm at ${iso(target)}, against the market's ${th.value} cm line.`;

    return [{
      id: draftId(m, "pegel", `${day(lastAt)}T${lastAt.getUTCHours()}`),
      marketAddress: m.address,
      question: m.question,
      probe: "pegel",
      createdAt: iso(now),
      leans: lean,
      headline: `${gauge}: ${last.v} cm now, ${round(basis)} cm projected at target (line ${th.value})`,
      fact,
      source: `WSV PEGELONLINE REST API, station ${uuid}: observed W series and the WV forecast/estimate series, read ${iso(now)}.`,
      why: `The market settles on the ${gauge} reading at ${iso(target)} being ${cmpWords[th.cmp]} ${th.value} cm; the official forecast and the current trend bear directly on that reading.`,
      working,
      links: [`${API}/${uuid}/WV/measurements.json`],
      csv: { name: `${station.longname.toLowerCase()}-${day(now)}.csv`, body: toCsv(rows) },
      readings: { latest_cm: last.v, trend_cm_per_day: round(perHour * 24), projected_cm: round(basis), threshold_cm: th.value },
    }];
  },
};
