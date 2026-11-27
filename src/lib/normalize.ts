// Normalising codes, dates, quantities and units so documents from different companies can be joined.

export const alnum = (s: string) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Linking variants of an identifier: "SN41236A/B" -> SN41236AB, SN41236A; "MSNU 154565-9" -> MSNU1545659. */
export function variants(v: string): string[] {
  const raw = String(v ?? '').trim();
  if (!raw) return [];
  const out = new Set<string>();
  const a = alnum(raw);
  if (a.length >= 3) out.add(a);
  if (raw.includes('/')) { const b = alnum(raw.split('/')[0]); if (b.length >= 5) out.add(b); }
  // Long numbers padded with zeros ("00076491" vs "76491")
  if (/^0+\d{4,}$/.test(a)) out.add(a.replace(/^0+/, ''));
  // Prefixed system order numbers: GPU000000000SE186786 -> SE186786
  const m = a.match(/^[A-Z]{2,4}0{5,}([A-Z]{0,3}\d{4,})$/);
  if (m) out.add(m[1]);
  return [...out];
}

const CONF: Record<string, string> = { '0': 'O', '1': 'I', '5': 'S', '8': 'B', '2': 'Z', '6': 'G' };
/** Fold characters people and OCR confuse (5/S, 0/O, 1/I, 8/B) to spot mistyped references. */
export const fold = (s: string) => s.replace(/[012568]/g, c => CONF[c]);

export const isContainer = (s: string) => /^[A-Z]{4}\d{7}$/.test(alnum(s));

/** Does a lot code refer to the target lot? Exact, or one code inside the other at a clean boundary
 *  (Q166 inside the label code LQ166-19:36I0364L, but not Q166 inside Q1667). Targets are given as written. */
const seg = (s: string) => String(s ?? '').toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9]/g, c => ('-:/._'.includes(c) ? '|' : ''));
function inside(short: string, longRaw: string): boolean {
  const s = seg(longRaw);
  let from = 0;
  for (;;) {
    const i = s.indexOf(short, from);
    if (i < 0) return false;
    const before = s[i - 1] ?? '|', after = s[i + short.length] ?? '|';
    const okBefore = !(/\d/.test(short[0]) && /\d/.test(before));
    const okAfter = /\d/.test(short[short.length - 1]) ? !/\d/.test(after) : !/[A-Z]/.test(after);
    if (okBefore && okAfter) return true;
    from = i + 1;
  }
}
const codeLike = (n: string) => n.length >= 4 && /[A-Z]/.test(n) && /\d/.test(n);
export function lotMatches(code: string, targets: string[]): boolean {
  const n = alnum(code);
  if (!n) return false;
  for (const raw of targets) {
    const t = alnum(raw);
    if (!t) continue;
    if (n === t) return true;
    if (codeLike(t) && n.length > t.length && inside(t, code)) return true;
    if (codeLike(n) && t.length > n.length && inside(n, raw)) return true;
  }
  return false;
}

const MONTHS: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const pad = (n: number) => String(n).padStart(2, '0');
const yr = (y: number) => (y < 100 ? 2000 + y : y);

/** Best-effort ISO date (YYYY-MM-DD, with " HH:MM" if there is a time). Day-first for slashed dates. */
export function isoDate(v: any): string | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000); return d.toISOString().slice(0, 10); }
    return undefined;
  }
  const s = String(v).trim();
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}` + (m[4] && !(m[4] === '00' && m[5] === '00') ? ` ${m[4]}:${m[5]}` : '');
  m = s.match(/(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m) { const d = +m[1], mo = +m[2]; if (mo <= 12 && d <= 31) return `${yr(+m[3])}-${pad(mo)}-${pad(d)}` + (m[4] ? ` ${pad(+m[4])}:${m[5]}` : ''); }
  m = s.match(/(\d{1,2})[-\s]([A-Za-z]{3})[A-Za-z]*[-\s,]+(\d{2,4})/);
  if (m && MONTHS[m[2].toUpperCase()]) return `${yr(+m[3])}-${pad(MONTHS[m[2].toUpperCase()])}-${pad(+m[1])}`;
  m = s.match(/^([A-Za-z]{3})[A-Za-z]*[-\s]+(\d{4})$/);       // "JUN 2028"
  if (m && MONTHS[m[1].toUpperCase()]) return `${m[2]}-${pad(MONTHS[m[1].toUpperCase()])}`;
  m = s.match(/^(\d{1,2})[./](\d{4})$/);                         // "12.2027"
  if (m && +m[1] <= 12) return `${m[2]}-${pad(+m[1])}`;
  return undefined;
}
export const dateOnly = (d?: string) => (d ? d.slice(0, 10) : undefined);

const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDate(d?: string): string {
  if (!d) return '';
  const m = d.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?(?: (\d{2}:\d{2}))?/);
  if (!m) return d;
  return (m[3] ? +m[3] + ' ' : '') + MON3[+m[2] - 1] + ' ' + m[1] + (m[4] ? ' ' + m[4] : '');
}
export const fmtRange = (a?: string, b?: string) => (!a ? '' : !b || dateOnly(a) === dateOnly(b) ? fmtDate(a) : `${fmtDate(a)} to ${fmtDate(b)}`);

export function num(v: any): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const s = String(v).replace(/\s/g, '');
  // 1.234,56 (EU) vs 1,234.56
  let t = s;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) t = s.replace(/\./g, '').replace(',', '.');
  else t = s.replace(/,/g, '');
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : undefined;
}
export const fmtN = (n?: number) => (n === undefined || n === null ? '' : Number(n).toLocaleString('en-GB', { maximumFractionDigits: 2 }));

/** Unit groups: pack-level (case, tray, carton) and each-level (jar, pouch, can, piece). */
export function uomGroup(u?: string): string {
  const s = String(u ?? '').toLowerCase().trim();
  if (!s) return '';
  if (/^(cs|case|cases|ctn|carton|cartons|tray|trays|tr\d*|box|boxes|crt|crate|pack|packs|outer|outers)$/.test(s) || /case|carton|tray/.test(s)) return 'cases';
  if (/^(pc|pcs|piece|pieces|jar|jars|pouch|pouches|can|cans|tin|tins|unit|units|ea|each|bottle|bottles|tube|tubes|numbers?)$/.test(s) || /jar|pouch|can\b|tin|bottle|tube|piece/.test(s)) return 'units';
  if (/^(pal|pallet|pallets|plt)$/.test(s)) return 'pallets';
  if (/^(kg|kgs|kgm|kilo|kilos|kilogram)/.test(s)) return 'kg';
  if (/^(mt|t|ton|tons|tonne|tonnes)$/.test(s)) return 't';
  return s;
}
