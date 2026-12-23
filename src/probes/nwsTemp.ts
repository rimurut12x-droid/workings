import type { Draft } from "../draft.ts";
import { getJson } from "../http.ts";
import type { Market } from "../markets.ts";
import { type Probe, day, draftId, iso, parseQuestionTime, parseThreshold, round, sideFor, toCsv } from "./common.ts";

// NWS daily climate report (CLI) temperature markets. The CLI day runs midnight to midnight local
// standard time. Reads the NWS gridded hourly temperature forecast for the station's grid cell and
// takes the lowest/highest hour inside that exact window.

const STATIONS: Record<string, { name: string; lat: number; lon: number; utcOffset: number }> = {
  NYC: { name: "Central Park, NY", lat: 40.7789, lon: -73.9692, utcOffset: -5 },
};

interface Grid { properties: { updateTime: string; temperature: { values: { validTime: string; value: number }[] } } }

const cToF = (c: number) => (c * 9) / 5 + 32;

export const nwsTemp: Probe = {
  name: "nws-temp",
  reads: "NWS gridded hourly temperature forecast over the CLI day (midnight to midnight local standard time)",
  matches: (m) => /issuedby=NYC|Central Park/i.test(m.dataSources.join(" ") + m.question) && /(minimum|maximum) temperature/i.test(m.question),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const st = STATIONS.NYC;
    const date = parseQuestionTime(m.question);
    const th = parseThreshold(m.question);
    if (!date || !th) return [];
    const isMin = /minimum/i.test(m.question);
    const point = await getJson<{ properties: { forecastGridData: string } }>(`https://api.weather.gov/points/${st.lat},${st.lon}`);
    const grid = await getJson<Grid>(point.properties.forecastGridData);
    const from = date.getTime() - st.utcOffset * 3_600_000;
    const to = from + 86_400_000;

    const hours: { t: number; f: number }[] = [];
    for (const v of grid.properties.temperature.values) {
      const [start, dur] = v.validTime.split("/");
      const h = Number(dur.match(/PT(\d+)H/)?.[1] ?? 1);
      for (let i = 0; i < h; i++) {
        const t = Date.parse(start) + i * 3_600_000;
        if (t >= from && t < to) hours.push({ t, f: cToF(v.value) });
      }
    }
    if (!hours.length) return [];
    const pick = hours.reduce((a, b) => (isMin ? (b.f < a.f ? b : a) : b.f > a.f ? b : a), hours[0]);
    const covered = round(hours.length, 0);
    const value = Math.round(pick.f);
    const leans = sideFor(th.cmp === "at_least" ? value >= th.value : th.cmp === "below" ? value < th.value : value > th.value);
    const rows: (string | number)[][] = [["hour_utc", "forecast_temp_f"]];
    for (const h of hours) rows.push([iso(new Date(h.t)), round(h.f, 1)]);

    return [{
      id: draftId(m, "nws-temp", grid.properties.updateTime.replace(/\W+/g, "")),
      marketAddress: m.address,
      question: m.question,
      probe: "nws-temp",
      createdAt: iso(now),
      leans,
      headline: `${st.name} ${day(date)}: forecast ${isMin ? "min" : "max"} ${value}°F vs line ${th.value}°F`,
      fact: `The NWS gridded forecast for ${st.name} (updated ${grid.properties.updateTime}) gives a ${isMin ? "lowest" : "highest"} hourly temperature of ${round(pick.f, 1)}°F (${value}°F rounded) at ${iso(new Date(pick.t))} within the CLI day ${day(date)} (00:00-24:00 local standard time = ${iso(new Date(from))} to ${iso(new Date(to))}), against the market's ${th.value}°F line.`,
      source: `NWS API forecastGridData for the ${st.name} grid cell, updated ${grid.properties.updateTime}, read ${iso(now)}.`,
      why: `The market settles on the ${isMin ? "minimum" : "maximum"} in the CLI report for ${day(date)}, which covers midnight to midnight local standard time; this forecast is taken over exactly that window.`,
      working: [
        `Hours of forecast inside the CLI window: ${covered} of 24${covered < 24 ? " (the forecast grid ends before the window does)" : ""}.`,
        `${isMin ? "Lowest" : "Highest"} hour: ${round(pick.f, 1)}°F at ${iso(new Date(pick.t))}. Line: ${th.value}°F.`,
      ],
      links: [point.properties.forecastGridData],
      csv: { name: `nyc-${day(date)}-hourly.csv`, body: toCsv(rows) },
      readings: { forecast: value, line: th.value, hours_covered: covered },
    }];
  },
};
