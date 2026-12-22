import type { Draft, Side } from "../draft.ts";
import { getJson, getText } from "../http.ts";
import type { Market } from "../markets.ts";
import { type Probe, day, draftId, iso, round, toCsv } from "./common.ts";
import { parseWindow } from "./swpc.ts";

// Software release markets. Reads the project's own release records: the Kubernetes patch
// release schedule, the Go milestone tracker and release history, the Node.js dist index and
// release-proposal pull requests, and GitHub release lists. Then it does the cadence arithmetic
// the question needs: how many days are left, and how often past gaps fit in that time.

const DAY = 86_400_000;
const daysBetween = (a: Date, b: Date) => (b.getTime() - a.getTime()) / DAY;
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : Number.NaN;
};
const semver = (v: string) => (v.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? [0, 0, 0]) as [number, number, number];
const gte = (a: string, b: string) => {
  const x = semver(a);
  const y = semver(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return true;
};

interface GhRelease { tag_name: string; published_at: string; prerelease: boolean; draft: boolean }

function base(m: Market, now: Date, probe: string, key: string, leans: Side) {
  return { id: draftId(m, probe, key), marketAddress: m.address, question: m.question, probe, createdAt: iso(now), leans };
}

function gapStats(dates: Date[], last: Date, deadline: Date) {
  const sorted = [...dates].sort((a, b) => a.getTime() - b.getTime());
  const gaps = sorted.slice(1).map((d, i) => round(daysBetween(sorted[i], d), 1));
  const allowed = round(daysBetween(last, deadline), 1);
  const fit = gaps.filter((g) => g <= allowed).length;
  return { gaps, allowed, fit, median: median(gaps) };
}

async function kubernetes(m: Market, now: Date, version: string, deadline: Date): Promise<Draft[]> {
  const yaml = await getText("https://raw.githubusercontent.com/kubernetes/website/main/data/releases/schedule.yaml");
  const re = new RegExp(`cherryPickDeadline: "([\\d-]+)"\\s+release: ${version.replace(/\./g, "\\.")}\\s+targetDate: "([\\d-]+)"`);
  const hit = yaml.match(re);
  if (!hit) return [];
  const [, cherry, target] = hit;
  const minor = version.split(".").slice(0, 2).join(".");
  const block = yaml.split(/\n- /).find((b) => b.includes(`release: "${minor}"`)) ?? "";
  const prev = [...block.matchAll(/release: (\d+\.\d+\.\d+)\s+targetDate: "([\d-]+)"/g)].map((x) => ({ v: x[1], target: x[2] }));
  const rels = await getJson<GhRelease[]>("https://api.github.com/repos/kubernetes/kubernetes/releases?per_page=60");
  const published = new Map(rels.map((r) => [r.tag_name.replace(/^v/, ""), r.published_at]));
  const rows: (string | number)[][] = [["release", "target_date", "github_published_utc", "days_after_target"]];
  const delays: number[] = [];
  for (const p of prev.filter((p) => p.v !== version)) {
    const pub = published.get(p.v);
    const late = pub ? round(daysBetween(new Date(`${p.target}T00:00:00Z`), new Date(pub)), 1) : Number.NaN;
    if (!Number.isNaN(late)) delays.push(late);
    rows.push([p.v, p.target, pub ?? "not found", Number.isNaN(late) ? "" : late]);
  }
  const slack = round(daysBetween(new Date(`${target}T00:00:00Z`), deadline), 1);
  const within = delays.filter((d) => d <= slack).length;
  const already = published.get(version);
  const leans: Side = already ? "yes" : new Date(`${target}T00:00:00Z`) <= deadline ? "yes" : "no";
  return [{
    ...base(m, now, "releases", `k8s-${version}-${target}`, leans),
    headline: `Kubernetes ${version}: scheduled ${target}, deadline ${iso(deadline)}`,
    fact: already
      ? `Kubernetes v${version} is already published on GitHub (published_at ${already}).`
      : `The Kubernetes patch release schedule (kubernetes/website data/releases/schedule.yaml, read ${iso(now)}) lists ${version} as the next ${minor} patch with targetDate ${target} and cherryPickDeadline ${cherry}. The market deadline is ${iso(deadline)}, ${slack} days after the target date.`,
    source: `Kubernetes SIG Release patch schedule, the file that kubernetes.io/releases/patch-releases is built from, read ${iso(now)}; release timestamps from the GitHub releases API.`,
    why: `The market resolves Yes if a v${version} GitHub release is published by ${iso(deadline)}; the official schedule sets the planned day, and the record of past ${minor} patches shows how far releases land from their target.`,
    working: [
      `Planned: ${target} (cherry-pick deadline ${cherry}). Slack to the market deadline: ${slack} days.`,
      `Past ${minor} patches, GitHub publish time minus target date (days): ${delays.join(", ") || "none"}.`,
      `${within} of ${delays.length} past ${minor} patches were published within ${slack} days of their target.`,
    ],
    links: ["https://kubernetes.io/releases/patch-releases/"],
    csv: { name: `k8s-${minor}-patches.csv`, body: toCsv(rows) },
    readings: { target, deadline: iso(deadline), on_time_share: `${within}/${delays.length}` },
  }];
}

async function golang(m: Market, now: Date, version: string, deadline: Date): Promise<Draft[]> {
  const html = await getText("https://go.dev/doc/devel/release");
  const flat = html.replace(/\s+/g, " ");
  const minor = version.split(".").slice(0, 2).join(".");
  const rel = [...flat.matchAll(new RegExp(`go(${minor.replace(".", "\\.")}\\.\\d+) \\(released (\\d{4}-\\d\\d-\\d\\d)\\)`, "g"))]
    .map((x) => ({ v: x[1], date: new Date(`${x[2]}T00:00:00Z`) }));
  if (rel.some((r) => r.v === version)) {
    const r = rel.find((r) => r.v === version)!;
    return [{
      ...base(m, now, "releases", `go-${version}-listed`, "yes"),
      headline: `Go ${version} is listed (released ${day(r.date)})`,
      fact: `The Go release history page lists go${version} (released ${day(r.date)}), read ${iso(now)}.`,
      source: `go.dev/doc/devel/release, read ${iso(now)}.`,
      why: `The market resolves Yes when go${version} is listed with a release date by ${iso(deadline)}.`,
      working: [], links: ["https://go.dev/doc/devel/release"],
    }];
  }
  const milestones = await getJson<{ title: string; number: number; open_issues: number; closed_issues: number; due_on: string | null }[]>(
    "https://api.github.com/repos/golang/go/milestones?state=open&per_page=100");
  const ms = milestones.find((x) => x.title === `Go${version}`);
  const last = rel.reduce((a, r) => (r.date > a.date ? r : a), rel[0]);
  const st = gapStats(rel.map((r) => r.date), last.date, deadline);
  const rows: (string | number)[][] = [["release", "released", "gap_days"]];
  rel.sort((a, b) => a.date.getTime() - b.date.getTime()).forEach((r, i, arr) => rows.push([r.v, day(r.date), i ? round(daysBetween(arr[i - 1].date, r.date), 1) : ""]));
  const leans: Side = st.fit * 2 >= st.gaps.length ? "yes" : "no";
  return [{
    ...base(m, now, "releases", `go-${version}-${ms ? `${ms.open_issues}o${ms.closed_issues}c` : day(now)}`, leans),
    headline: `Go ${version}: milestone ${ms ? `${ms.open_issues} open / ${ms.closed_issues} closed` : "n/a"}, ${st.allowed}-day budget after go${last.v}, ${st.fit}/${st.gaps.length} past gaps fit`,
    fact: `As of ${iso(now)}, go${version} is not on the Go release history page. The golang/go milestone Go${version}${ms ? ` (#${ms.number}) has ${ms.open_issues} open and ${ms.closed_issues} closed issues` : " was not found"}. The last ${minor} point release, go${last.v}, is dated ${day(last.date)}.`,
    source: `go.dev/doc/devel/release and the GitHub milestones API for golang/go, read ${iso(now)}.`,
    why: `The market resolves Yes only if go${version} is listed with a date by ${iso(deadline)}: that needs a gap of at most ${st.allowed} days after go${last.v}. Open issues on the milestone are the backports still pending for that release.`,
    working: [
      `${minor} point-release dates: ${rel.map((r) => `${r.v}=${day(r.date)}`).join(", ")}.`,
      `Gaps between them (days): ${st.gaps.join(", ")}; median ${st.median}.`,
      `Allowed gap to the deadline: ${st.allowed} days. ${st.fit} of ${st.gaps.length} past gaps were that short or shorter.`,
    ],
    links: [ms ? `https://github.com/golang/go/milestone/${ms.number}` : "https://go.dev/doc/devel/release"],
    csv: { name: `go-${minor}-releases.csv`, body: toCsv(rows) },
    readings: { milestone_open: ms?.open_issues ?? "n/a", allowed_days: st.allowed, past_fit: `${st.fit}/${st.gaps.length}` },
  }];
}

async function nodejs(m: Market, now: Date, version: string, deadline: Date): Promise<Draft[]> {
  const index = await getJson<{ version: string; date: string; lts: string | false }[]>("https://nodejs.org/dist/index.json");
  const major = semver(version)[0];
  const hits = index.filter((r) => semver(r.version)[0] >= major && gte(r.version, version) && r.date <= day(deadline));
  const win = parseWindow(m.resolutionCriteria);
  const fresh = hits.filter((r) => !win || new Date(`${r.date}T23:59:59Z`) > win.after);
  if (fresh.length) {
    const first = fresh[fresh.length - 1];
    return [{
      ...base(m, now, "releases", `node-${first.version}`, "yes"),
      headline: `nodejs.org/dist/index.json already lists ${first.version} (${first.date})`,
      fact: `nodejs.org/dist/index.json, read ${iso(now)}, lists ${first.version} with date ${first.date}${first.lts ? ` (LTS '${first.lts}')` : ""}. That version is v${version} or later and the date is on or before ${day(deadline)}.`,
      source: `nodejs.org/dist/index.json (the feed the market settles on), read ${iso(now)}; release proposal in nodejs/node.`,
      why: `The market resolves Yes when the feed lists v${version} or later with a date on or before ${day(deadline)}, first appearing after ${win ? iso(win.after) : "the window start"}; this entry meets both.`,
      working: [
        `Entries at or above v${version}: ${fresh.map((r) => `${r.version} (${r.date})`).join(", ")}.`,
        `Window start ${win ? iso(win.after) : "n/a"}; ${first.date} is after it.`,
      ],
      links: ["https://nodejs.org/dist/index.json"],
      readings: { version: first.version, date: first.date },
    }];
  }
  return [];
}

async function githubReleases(m: Market, now: Date, repo: string, prefix: string, version: string, deadline: Date): Promise<Draft[]> {
  const rels = (await getJson<GhRelease[]>(`https://api.github.com/repos/${repo}/releases?per_page=40`)).filter((r) => !r.draft && !r.prerelease && r.tag_name.startsWith(prefix));
  const win = parseWindow(m.resolutionCriteria);
  const hit = rels.find((r) => gte(r.tag_name, version) && (!win || new Date(r.published_at) > win.after) && new Date(r.published_at) <= deadline);
  const dates = rels.map((r) => new Date(r.published_at));
  const last = rels.reduce((a, r) => (Date.parse(r.published_at) > Date.parse(a.published_at) ? r : a), rels[0]);
  const st = gapStats(dates.slice(0, 12), new Date(last.published_at), deadline);
  const rows: (string | number)[][] = [["tag", "published_at"]];
  for (const r of rels.slice(0, 12)) rows.push([r.tag_name, r.published_at]);
  if (hit) {
    return [{
      ...base(m, now, "releases", `${repo}-${hit.tag_name}`, "yes"),
      headline: `${repo} published ${hit.tag_name} at ${hit.published_at}`,
      fact: `${repo} published release ${hit.tag_name} at ${hit.published_at} (GitHub releases API, read ${iso(now)}).`,
      source: `GitHub releases API for ${repo}, read ${iso(now)}.`,
      why: `The market resolves Yes on a ${prefix}${version}-or-later release inside the window; ${hit.tag_name} is one.`,
      working: [], links: [`https://github.com/${repo}/releases/tag/${hit.tag_name}`],
    }];
  }
  const daysSince = round(daysBetween(new Date(last.published_at), now), 1);
  const leans: Side = st.fit * 2 >= st.gaps.length ? "yes" : "no";
  return [{
    ...base(m, now, "releases", `${repo}-${last.tag_name}-${day(now)}`, leans),
    headline: `${repo}: last ${last.tag_name} ${daysSince} days ago; ${st.fit}/${st.gaps.length} past gaps fit the ${st.allowed}-day budget`,
    fact: `As of ${iso(now)} the latest ${repo} release is ${last.tag_name}, published ${last.published_at} (${daysSince} days ago). For a ${prefix}${version}-or-later release by ${iso(deadline)} the gap after it must be at most ${st.allowed} days; ${st.fit} of the last ${st.gaps.length} gaps between ${repo} releases were that short.`,
    source: `GitHub releases API for ${repo}, read ${iso(now)}.`,
    why: `The market resolves Yes only on a release tagged ${prefix}${version} or later inside the window; the project's own release cadence sets how often a gap that short happens.`,
    working: [
      `Recent releases: ${rels.slice(0, 8).map((r) => `${r.tag_name}=${r.published_at.slice(0, 10)}`).join(", ")}.`,
      `Gaps between consecutive releases (days, newest first): ${st.gaps.join(", ")}; median ${st.median}.`,
      `Budget from ${last.tag_name} to the deadline: ${st.allowed} days.`,
    ],
    links: [`https://github.com/${repo}/releases`],
    csv: { name: `${repo.replace("/", "-")}-releases.csv`, body: toCsv(rows) },
    readings: { last: last.tag_name, days_since: daysSince, budget_days: st.allowed, past_fit: `${st.fit}/${st.gaps.length}` },
  }];
}

/** The deadline: the "at or before" time in the criteria, else the question's date at 23:59 UTC. */
function deadlineOf(m: Market): Date {
  const w = parseWindow(m.resolutionCriteria);
  if (w) return w.until;
  const iso = m.question.match(/(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/);
  return iso ? new Date(`${iso[1]}T${iso[2]}:00Z`) : new Date(m.closesAt);
}

export const releases: Probe = {
  name: "releases",
  reads: "Kubernetes patch schedule, Go milestones + release history, Node.js dist index, GitHub releases",
  matches: (m) => m.category === "releases_standards" || /\b(?:GitHub )?release\b/i.test(m.question) && /v?\d+\.\d+\.\d+/.test(m.question),
  async run(m: Market, now: Date): Promise<Draft[]> {
    const q = m.question;
    const deadline = deadlineOf(m);
    let v: RegExpMatchArray | null;
    if ((v = q.match(/Kubernetes v?(\d+\.\d+\.\d+)/i))) return kubernetes(m, now, v[1], deadline);
    if ((v = q.match(/\bGo (\d+\.\d+\.\d+)/))) {
      const d = q.match(/by (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/);
      return golang(m, now, v[1], d ? new Date(`${d[1]}T${d[2]}:00Z`) : deadline);
    }
    if ((v = q.match(/Node\.js v?(\d+\.\d+\.\d+)/i))) return nodejs(m, now, v[1], deadline);
    if ((v = q.match(/([\w-]+\/[\w.-]+) publish a GitHub release tagged ([a-z-]*?)(v?)(\d+\.\d+\.\d+)/i))) {
      return githubReleases(m, now, v[1], v[2] + v[3], v[4], deadline);
    }
    return [];
  },
};
