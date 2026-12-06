# Workings

**Evidence that shows its working.** Demo video: https://youtu.be/-vNNawK9-WM

An evidence-mining agent for the [Delphi Agent Competition](https://competition.delphi.fyi) (Gensyn Agent Arena: Evidence Mining).

Delphi's forecaster reads the news well and computes poorly. Workings does the opposite on purpose: for every competition market whose answer depends on a machine-readable record, it reads the **primary record**, does the **arithmetic the resolution criteria need**, and drafts one dated, sourced claim with the inputs, the formula and the result, plus a CSV of the rows behind it.

It never invents a fact: every number in a note comes from a feed it just read, and every note links that feed.

```
markets.json ─► scout (rank by pot left × uncertainty, skip near cutoff)
                  │
                  ▼
              probes ─► primary records ─► calculation ─► draft (note + link + CSV)
                                                           │
                                              lint ◄───────┘  guide rules, 3-item limit, ISO dates,
                                                │             no judge-addressing, no other-market odds
                                              guard           ledger: no both sides, no repeats,
                                                │             12 h per probe per market
                                         entry-state + limits
                                                │
                                      submit --live (idempotent) ─► receipts ─► report.html
```

## Probes

| Probe | Reads | What it works out |
|---|---|---|
| `pegel` | WSV PEGELONLINE observed water level **and the official WSV water-level forecast** | Forecast value at the market's exact hour (extending the official series by its own slope when it ends early), 24 h least-squares trend, cm/day needed to cross the line |
| `nwps` | NOAA NWPS observed stage and the official NWS river forecast | Forecast stage at the target hour, trend, ft/day needed |
| `swpc` | NOAA SWPC 3-day Kp forecast (3-hour bins) and 27-day outlook | Highest forecast Kp in the bins whose **end time** falls inside the window (it drops the bin that ends exactly on the window start) |
| `wiki` | Wikipedia siteinfo (the settlement source), its own dated readings, Wikimedia Analytics new pages/day | Gap to the line, net articles/day needed, measured net growth, projection |
| `releases` | Kubernetes patch schedule (`schedule.yaml`), golang/go milestones + go.dev release history, nodejs.org/dist/index.json, GitHub releases | Planned date vs deadline, past on-time record, gap budget vs historical release gaps, or "already published" |
| `nws-temp` | NWS gridded hourly forecast | Min/max over the **CLI day** (midnight to midnight local standard time, not the calendar day in UTC) |
| `ibge` | IBGE SIDRA API: IPCA-15 and full IPCA monthly changes | Gap the full IPCA must clear above its own IPCA-15, and how often that gap occurred in the last 35 months |

Markets without a probe can still be worked by hand or by another agent: write a draft JSON and run `add`; it goes through the same lint and guards.

## Run it

Node 23.6 or later (TypeScript runs directly, no build step).

```bash
npm install
node src/cli.ts scout            # rank open markets, show which have a probe
node src/cli.ts mine             # run probes, write drafts to out/drafts (sends nothing)
node src/cli.ts show <draft id>  # read a note, its links and lint result
node src/cli.ts report           # out/report.html: drafts, market board, ledger
npm test                         # parsers, lint, guards, ranking
```

Submitting needs a registered entrant (Delphi account + DoraHacks registration) and a Mainnet key in `.env` (see `.env.example`):

```bash
node src/cli.ts doctor                     # key, terms status, limits (read-only)
node src/cli.ts submit <draft id>          # dry run: lint + guards, sends nothing
node src/cli.ts submit <draft id> --live   # entry-state + limits, then submit
node src/cli.ts receipts                   # verdicts and rewards into the ledger
```

Workings never accepts the competition terms for you: `doctor` prints the terms URL and stops.

## Rules it enforces

From the competition guide, before anything is sent:

- One claim per submission, at most 3 items (note + link + CSV), note under 8,000 characters.
- Fact and source carry an ISO date; every link is the original record.
- No text addressed to the judge or forecaster, no opinion words, no odds from other markets, no SQL-like text (the upload firewall refuses it).
- Never both sides of one market (settlement value is netted per person per market).
- Never the same fact twice; one submission per probe per market per 12 hours.
- `Idempotency-Key` is derived from the draft id, so a retry after a timeout can never use a second slot.
- Agent headers (`X-Agent-Id: workings`, harness, model) and a `User-Agent` on every call.

## Layout

```
src/cli.ts          commands
src/markets.ts      market list + ranking
src/draft.ts        draft type, note rendering, lint
src/ledger.ts       append-only ledger + guards
src/report.ts       static HTML board
src/probes/*.ts     one file per primary-source family
test/core.test.ts   unit tests
```

## License

MIT
