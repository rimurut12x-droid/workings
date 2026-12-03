import assert from "node:assert/strict";
import { test } from "node:test";
import { type Draft, itemCount, lint, renderNote } from "../src/draft.ts";
import { type Entry, guard } from "../src/ledger.ts";
import { type Market, rankMarkets } from "../src/markets.ts";
import { meets, parseQuestionTime, parseThreshold, slope, valueAt } from "../src/probes/common.ts";
import { parseOutlook, parseThreeDay, parseWindow } from "../src/probes/swpc.ts";

const draft = (over: Partial<Draft> = {}): Draft => ({
  id: "0xabc-test-1",
  marketAddress: `0x${"a".repeat(40)}`,
  question: "Will X?",
  probe: "test",
  createdAt: "2026-12-03T00:00:00Z",
  leans: "yes",
  headline: "h",
  fact: "The gauge read 107 cm at 2026-12-03T17:30:00Z.",
  source: "WSV, read 2026-12-03T17:32:00Z.",
  why: "It settles on the reading.",
  working: ["a", "b"],
  links: ["https://example.org/record"],
  ...over,
});

test("parseThreshold reads the line and its direction", () => {
  assert.deepEqual(parseThreshold("Will the Rhine gauge at Kaub read below 85 cm at 12:00 UTC on Dec 7, 2026?"), { cmp: "below", value: 85 });
  assert.deepEqual(parseThreshold("Will NWS gauge CIRI2 read ≥17.5 ft at 12:00 UTC on Dec 8, 2026?"), { cmp: "at_least", value: 17.5 });
  assert.deepEqual(parseThreshold("Will English Wikipedia siteinfo API show ≥7,275,500 articles?"), { cmp: "at_least", value: 7275500 });
  assert.deepEqual(parseThreshold("Will Central Park's minimum temperature on Dec 10, 2026 be 38°F or higher?"), { cmp: "at_least", value: 38 });
  assert.deepEqual(parseThreshold("Will the K-index reach 5.00 or higher in any 3-hour period?"), { cmp: "at_least", value: 5 });
});

test("parseQuestionTime returns UTC", () => {
  assert.equal(parseQuestionTime("read below 85 cm at 12:00 UTC on Dec 7, 2026?")?.toISOString(), "2026-12-07T12:00:00.000Z");
  assert.equal(parseQuestionTime("on Dec 10, 2026 be 38°F")?.toISOString(), "2026-12-10T00:00:00.000Z");
});

test("meets, slope and valueAt", () => {
  assert.ok(meets("below", 84, 85) && !meets("below", 85, 85) && meets("at_least", 85, 85));
  assert.equal(slope([{ x: 0, y: 10 }, { x: 1, y: 8 }, { x: 2, y: 6 }]), -2);
  assert.equal(valueAt([{ t: 0, v: 0 }, { t: 10, v: 100 }], 5), 50);
  assert.equal(valueAt([{ t: 0, v: 0 }, { t: 10, v: 100 }], 11), null);
});

const THREE_DAY = `:Product: 3-Day Forecast
:Issued: 2026 Dec 03 1230 UTC
NOAA Kp index breakdown Dec 03-Dec 05 2026

             Dec 03       Dec 04       Dec 05
00-03UT       1.00         4.67 (G1)    4.67 (G1)
03-06UT       1.33         5.00 (G1)    3.33
21-00UT       3.33         3.67         3.67
`;

test("3-day forecast bins and the window edge", () => {
  const { issued, bins } = parseThreeDay(THREE_DAY);
  assert.equal(issued, "2026 Dec 03 1230 UTC");
  assert.equal(bins.length, 9);
  const g1 = bins.find((b) => b.kp === 5)!;
  assert.equal(g1.start.toISOString(), "2026-12-04T03:00:00.000Z");
  const w = parseWindow("strictly after 2026-12-05T00:00:00Z and at or before 2026-12-10T23:59:00Z")!;
  const inWin = bins.filter((b) => b.end > w.after && b.end <= w.until);
  // The Dec 04 21-00UT bin ends exactly at the window start: excluded. Dec 04 03-06UT (5.00) is outside.
  assert.equal(Math.max(...inWin.map((b) => b.kp)), 4.67);
  assert.ok(!inWin.some((b) => b.end.getTime() === w.after.getTime()));
});

test("27-day outlook rows", () => {
  const o = parseOutlook(":Issued: 2026 Nov 30 0508 UTC\n2026 Dec 04     105          25          5\n2026 Dec 05     110          20          4\n");
  assert.deepEqual(o.days.map((d) => d.kp), [5, 4]);
});

test("lint passes a good draft and catches bad ones", () => {
  assert.ok(lint(draft()).ok);
  assert.ok(!lint(draft({ links: [] })).ok);
  assert.ok(!lint(draft({ fact: "The gauge is low.", source: "WSV." })).ok, "needs a date");
  assert.ok(!lint(draft({ why: "The judge should see that this matters." })).ok, "addresses the judge");
  assert.ok(!lint(draft({ why: "Polymarket has it at 70%." })).ok, "other markets' odds");
  assert.ok(!lint(draft({ links: ["https://a.org/1", "https://a.org/2"], csv: { name: "x.csv", body: "a\n" } })).ok, "4 items");
  assert.equal(itemCount(draft({ csv: { name: "x.csv", body: "a\n" } })), 3);
  assert.match(renderNote(draft()), /^The gauge read[\s\S]*Source:[\s\S]*Why it matters:[\s\S]*Working:\n- a\n- b$/);
});

test("guard: no both sides, no repeats, 12-hour probe spacing", () => {
  const d = draft();
  const sent: Entry = { at: "2026-12-03T10:00:00Z", kind: "submit", draftId: "other", marketAddress: d.marketAddress, probe: "x", leans: "no", submissionId: "s1" };
  const now = new Date("2026-12-03T12:00:00Z");
  assert.ok(guard(d, [], now).ok);
  assert.match(guard(d, [sent], now).reasons.join(), /net out/);
  assert.match(guard(d, [{ ...sent, draftId: d.id, leans: "yes" }], now).reasons.join(), /already submitted/);
  assert.match(guard(d, [{ ...sent, leans: "yes", probe: "test" }], now).reasons.join(), /less than 12 h/);
  assert.ok(guard(d, [{ ...sent, leans: "yes", submissionId: undefined, kind: "error" }], now).ok, "errors used no slot");
});

test("rankMarkets drops closed markets and ones about to close", () => {
  const m = (over: Partial<Market>): Market => ({
    address: "0x1", question: "q", delphiUrl: "", category: "c", status: "open", odds: { yes: 0.5, no: 0.5 },
    closesAt: "", evidenceCutoffAt: "2026-12-05T00:00:00Z", evidenceOpen: true, pots: { judgement: "0", settlement: "0" },
    potsRemaining: { judgement: "10000000", settlement: "0" }, listedAt: null, resolutionCriteria: "", dataSources: [], settled: null, ...over,
  });
  const r = rankMarkets([m({}), m({ address: "0x2", evidenceOpen: false }), m({ address: "0x3", evidenceCutoffAt: "2026-12-03T12:30:00Z" }), m({ address: "0x4", odds: { yes: 0.95, no: 0.05 } })], new Date("2026-12-03T12:00:00Z"));
  assert.deepEqual(r.map((x) => x.market.address), ["0x1", "0x4", "0x3"]);
  assert.equal(r[2].score, 0);
  assert.ok(r[0].score > r[1].score);
});
