// Small fetch helpers. Every call sends a User-Agent (some sources block clients without one)
// and has a timeout, so one slow source never stalls a whole mining run.

export const USER_AGENT = "workings-evidence-agent/0.1 (+https://github.com/rimurut12x-droid/workings)";

export async function getText(url: string, timeoutMs = 20_000): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.text();
}

export async function getJson<T = unknown>(url: string, timeoutMs = 20_000): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}
