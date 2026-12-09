import { randomInt, randomUUID } from 'node:crypto';

/**
 * Random values for test objects. They are generated once, when an instance is created (or regenerated on request),
 * and then stored in the instance: every load of the test data writes the same values.
 */

const DIGITS = '0123456789';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const pick = <T>(xs: readonly T[] | string): T => xs[randomInt(xs.length)] as T;

/** `#` digit, `?` letter, `*` letter or digit, `\` makes the next character literal; anything else is copied. */
export function fromPattern(pattern: string): string {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) out += pattern[++i];
    else if (c === '#') out += pick(DIGITS);
    else if (c === '?') out += pick(LETTERS);
    else if (c === '*') out += pick(DIGITS + LETTERS);
    else out += c;
  }
  return out;
}

export function randomNumber(min: number, max: number, decimals = 0): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const f = 10 ** decimals;
  return randomInt(Math.round(lo * f), Math.round(hi * f) + 1) / f;
}

/**
 * A date given as YYYY-MM-DD, `oggi`/`today`, or relative to today: `-30d`, `+2m`, `-1y` (days, months, years; also
 * `g`/`a` for giorni/anni).
 */
export function parseDateSpec(spec: string, today = new Date()): Date {
  const s = spec.trim().toLowerCase();
  const base = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (!s || s === 'oggi' || s === 'today') return base;
  const rel = s.match(/^([+-]?\d+)\s*([dgmya])$/);
  if (rel) {
    const n = Number(rel[1]);
    const d = new Date(base);
    if (rel[2] === 'd' || rel[2] === 'g') d.setUTCDate(d.getUTCDate() + n);
    else if (rel[2] === 'm') d.setUTCMonth(d.getUTCMonth() + n);
    else d.setUTCFullYear(d.getUTCFullYear() + n);
    return d;
  }
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(d.getTime())) throw new Error(`data non valida: "${spec}" (usa AAAA-MM-GG, oggi, -30d, +2m, -1y)`);
  return d;
}

export function randomDate(from: string, to: string, withTime = false, today = new Date()): string {
  const DAY = 86_400_000;
  const a = parseDateSpec(from, today).getTime();
  const b = parseDateSpec(to, today).getTime();
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (!withTime) return new Date(lo + randomInt(Math.round((hi - lo) / DAY) + 1) * DAY).toISOString().slice(0, 10);
  // any second of the days in the range
  const t = lo + randomInt(Math.floor((hi + DAY - lo) / 1000)) * 1000;
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export const uuid = () => randomUUID();

// ---------------------------------------------------------------- codice fiscale

const SURNAMES = ['Rossi', 'Bianchi', 'Russo', 'Ferrari', 'Esposito', 'Romano', 'Colombo', 'Ricci', 'Marino', 'Greco', 'Bruno', 'Gallo'];
const NAMES_M = ['Mario', 'Luca', 'Marco', 'Paolo', 'Andrea', 'Giuseppe', 'Francesco', 'Alessandro'];
const NAMES_F = ['Giulia', 'Anna', 'Francesca', 'Sara', 'Chiara', 'Laura', 'Elena', 'Martina'];
/** a few municipalities (codice catastale), used when no place is given */
export const BIRTH_PLACES = ['H501', 'F205', 'F839', 'L219', 'G273', 'D969', 'A944', 'D612', 'A662', 'C351', 'L736', 'L781'];

const MONTHS = 'ABCDEHLMPRST';
const ODD: Record<string, number> = {};
'1 0 5 7 9 13 15 17 19 21 2 4 18 20 11 3 6 8 12 14 16 10 22 25 24 23'
  .split(' ')
  .forEach((v, i) => (ODD[LETTERS[i]] = Number(v)));
'1 0 5 7 9 13 15 17 19 21'.split(' ').forEach((v, i) => (ODD[DIGITS[i]] = Number(v)));
const EVEN = (c: string) => (DIGITS.includes(c) ? Number(c) : LETTERS.indexOf(c));

const letters = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
const consonants = (s: string) => letters(s).replace(/[AEIOU]/g, '');
const vowels = (s: string) => letters(s).replace(/[^AEIOU]/g, '');

const surnameCode = (s: string) => (consonants(s) + vowels(s) + 'XXX').slice(0, 3);
function nameCode(s: string) {
  const c = consonants(s);
  return c.length >= 4 ? c[0] + c[2] + c[3] : (c + vowels(s) + 'XXX').slice(0, 3);
}

/** Check character of the first 15 characters of a codice fiscale. */
export function fiscalCodeCheck(first15: string): string {
  let sum = 0;
  for (let i = 0; i < 15; i++) sum += i % 2 === 0 ? ODD[first15[i]] : EVEN(first15[i]);
  return LETTERS[sum % 26];
}

/**
 * A formally valid codice fiscale. Given parts are used (e.g. from other fields of the same instance), missing ones
 * are random: so it can match the name, surname, birth date and sex of the person, or be fully random.
 */
export function fiscalCode(p: { surname?: string; name?: string; birthDate?: string; sex?: string; birthPlace?: string } = {}): string {
  const sex = /^f/i.test(p.sex ?? '') ? 'F' : /^m/i.test(p.sex ?? '') ? 'M' : pick(['M', 'F']);
  const surname = letters(p.surname ?? '') ? p.surname! : pick(SURNAMES);
  const name = letters(p.name ?? '') ? p.name! : pick(sex === 'F' ? NAMES_F : NAMES_M);
  let birth = p.birthDate ? new Date(p.birthDate) : new Date(NaN);
  if (Number.isNaN(birth.getTime())) birth = new Date(randomDate('1950-01-01', '2002-12-31') + 'T00:00:00Z');
  const day = birth.getUTCDate() + (sex === 'F' ? 40 : 0);
  const place = /^[A-Z]\d{3}$/i.test(p.birthPlace ?? '') ? p.birthPlace!.toUpperCase() : pick(BIRTH_PLACES);
  const first15 =
    surnameCode(surname) +
    nameCode(name) +
    String(birth.getUTCFullYear() % 100).padStart(2, '0') +
    MONTHS[birth.getUTCMonth()] +
    String(day).padStart(2, '0') +
    place;
  return first15 + fiscalCodeCheck(first15);
}
