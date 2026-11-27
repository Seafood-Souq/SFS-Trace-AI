// Paces Gemini calls so a big upload does not trip the rate limit, and backs off when it does.
//  - at most `limit` calls run at once (SFS_MAX_CONCURRENT, default 3)
//  - on a per-minute 429 every call pauses for the delay Gemini asks for, and the limit drops by one
//  - the limit creeps back up after two quiet minutes

const MAX = Math.max(1, Number(process.env.SFS_MAX_CONCURRENT ?? 3));

let limit = MAX;
let running = 0;
let pausedUntil = 0;
let last429 = 0;
const waiting: (() => void)[] = [];

export const limiterStatus = () => ({ limit, max: MAX, running, queued: waiting.length, pausedForMs: Math.max(0, pausedUntil - Date.now()) });

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function acquire() {
  for (;;) {
    const wait = pausedUntil - Date.now();
    if (wait > 0) { await sleep(wait + Math.random() * 1500); continue; }
    if (running < limit) { running++; return; }
    await new Promise<void>(r => waiting.push(r));
  }
}
function release() {
  running--;
  if (limit < MAX && Date.now() - last429 > 120_000) { limit++; last429 = Date.now() - 60_000; }
  waiting.shift()?.();
}

export async function paced<T>(fn: () => Promise<T>): Promise<T> {
  await acquire();
  try { return await fn(); } finally { release(); }
}

/** Called when Gemini says "slow down": pause everyone and run fewer calls at once. */
export function backOff(delayMs: number) {
  last429 = Date.now();
  limit = Math.max(1, limit - 1);
  pausedUntil = Math.max(pausedUntil, Date.now() + delayMs);
  while (waiting.length) waiting.shift()!();      // let waiters see the pause
}

export interface RateInfo { kind: 'minute' | 'day' | 'credits' | 'busy' | null; retryMs: number; quota?: string }

/** Read a Gemini error: per-minute limit (wait and retry), daily quota or no credits (stop), or overloaded. */
export function rateInfo(e: any): RateInfo {
  const s = String(e?.message ?? e) + ' ' + String(e?.status ?? e?.code ?? '');
  const quota = s.match(/"quotaId"\s*:\s*"([^"]+)"/)?.[1] ?? s.match(/quota_?id[:=]\s*([\w]+)/i)?.[1];
  const delay = s.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/)?.[1] ?? s.match(/retry in (\d+(?:\.\d+)?)\s*s/i)?.[1];
  const retryMs = delay ? Math.ceil(Number(delay) * 1000) + 500 : 0;
  if (/billing|prepay|credit|insufficient.*(balance|funds)|payment/i.test(s) && /429|403|RESOURCE_EXHAUSTED|PERMISSION_DENIED/i.test(s)) return { kind: 'credits', retryMs: 0, quota };
  if (/429|RESOURCE_EXHAUSTED|rate limit|quota/i.test(s)) {
    if (/PerDay|per day|daily/i.test(quota ?? s)) return { kind: 'day', retryMs: 0, quota };
    return { kind: 'minute', retryMs: retryMs || 20_000, quota };
  }
  if (/503|UNAVAILABLE|overloaded|ECONNRESET|fetch failed|500|INTERNAL/i.test(s)) return { kind: 'busy', retryMs: retryMs || 5_000 };
  return { kind: null, retryMs: 0 };
}
