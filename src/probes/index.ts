import type { Probe } from "./common.ts";
import { ibge } from "./ibge.ts";
import { nwps } from "./nwps.ts";
import { nwsTemp } from "./nwsTemp.ts";
import { pegel } from "./pegel.ts";
import { releases } from "./releases.ts";
import { swpc } from "./swpc.ts";
import { wiki } from "./wiki.ts";

export const PROBES: Probe[] = [pegel, nwps, swpc, wiki, releases, nwsTemp, ibge];
