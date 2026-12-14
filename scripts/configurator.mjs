/**
 * "בנה לך רכב" (11/12/2026): בונה את data/configurator.json מהמערכת (Supabase דרך n8n),
 * ולא מהגיליון. המקור: website_configurator() — כל רכב פנוי במלאי, בדרך או שהוזמן מהספק,
 * עם יצרן / דגם / גימור / סוללה / חבילה / צבע חוץ ופנים / תוספות מנורמלים. בלי מחירים (החלטת אלעד).
 *
 * כתובת: CONFIGURATOR_URL, ואם אין — אותה כתובת של SHEET_CSV_URL עם configurator.json
 * במקום inventory.csv. אותו מפתח X-YM-Key.
 *
 * כישלון כאן לא מפיל את בניית האתר: הקובץ הקודם נשאר, והעמוד ממשיך לעבוד.
 */

import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { authHeaders, proxyKeyFromEnv, stripKey } from './images.mjs';

const ORDER = { stock: 0, transit: 1, ordered: 2 };

export function configuratorUrl() {
  if (process.env.CONFIGURATOR_URL) return process.env.CONFIGURATOR_URL;
  const s = process.env.SHEET_CSV_URL || '';
  if (!/inventory\.csv/.test(s)) return '';
  const u = s.replace('inventory.csv', 'configurator.json');
  return proxyKeyFromEnv() ? stripKey(u) : u;
}

const clean = s => (s == null ? '' : String(s).replace(/\s+/g, ' ').trim());
const slug = s => clean(s).toLowerCase().replace(/[^a-z0-9א-ת]+/g, '-').replace(/^-+|-+$/g, '');

/** units מהמערכת → דגמים. photos: { '<sid>': ['/assets/vehicles/...webp', ...] } מתוך inventory.json */
export function groupModels(units, photos = {}) {
  const by = new Map();
  for (const raw of units || []) {
    const u = {
      sid: clean(raw.sid).toUpperCase(),
      year: Number(raw.model_year) || null,
      status: ORDER[raw.status] !== undefined ? raw.status : 'ordered',
      trim: clean(raw.trim) || null,
      battery: clean(raw.battery) || null,
      pkg: clean(raw.pkg) || null,
      ext: clean(raw.ext) || null,
      int: clean(raw.int) || null,
      extras: [...new Set((raw.extras || []).map(clean).filter(Boolean))].sort(),
    };
    if (!/^[A-Z0-9]{6}$/.test(u.sid) || !clean(raw.make) || !clean(raw.model)) continue;
    const imgs = photos[u.sid];
    if (imgs && imgs.length) u.img = imgs[0];
    const key = slug(raw.make + ' ' + raw.model);
    if (!by.has(key)) by.set(key, { key, make: clean(raw.make), model: clean(raw.model), units: [] });
    by.get(key).units.push(u);
  }
  const models = [...by.values()].map(m => {
    m.units.sort((a, b) => ORDER[a.status] - ORDER[b.status] || String(a.trim).localeCompare(String(b.trim)) || a.sid.localeCompare(b.sid));
    const counts = { stock: 0, transit: 0, ordered: 0 };
    m.units.forEach(u => counts[u.status]++);
    m.counts = counts;
    m.years = [...new Set(m.units.map(u => u.year).filter(Boolean))].sort();
    m.colors = [...new Set(m.units.map(u => u.ext).filter(Boolean))];
    const withImg = m.units.find(u => u.img);
    m.image = withImg ? withImg.img : null;
    return m;
  });
  // הכי זמין קודם: יותר רכבים במלאי, ואז סך הכל
  models.sort((a, b) => b.counts.stock - a.counts.stock || b.units.length - a.units.length || a.make.localeCompare(b.make));
  return models;
}

export async function buildConfigurator({ root, vehicles }) {
  const out = resolve(root, 'data/configurator.json');
  const url = configuratorUrl();
  if (!url) { console.log('קונפיגורטור: אין כתובת (CONFIGURATOR_URL / SHEET_CSV_URL) — דולג.'); return false; }

  let data;
  try {
    const res = await fetch(url, { redirect: 'follow', headers: authHeaders() });
    if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
    const text = await res.text();
    if (text.length > 5 * 1024 * 1024) throw new Error('תשובה גדולה מדי');
    data = JSON.parse(text);
    if (!Array.isArray(data.units)) throw new Error('אין units בתשובה');
  } catch (e) {
    console.log('קונפיגורטור: משיכה נכשלה (' + e.message + ') — הקובץ הקודם נשאר.');
    return false;
  }

  // תמונות אמיתיות של יחידות שכבר יש להן תמונות באתר (מזהה = 6 תווים אחרונים של השלדה)
  const photos = {};
  for (const v of vehicles || []) {
    if (v && v.id && Array.isArray(v.images) && v.images.length) photos[String(v.id).toUpperCase()] = v.images;
  }

  const models = groupModels(data.units, photos);
  const payload = { updated_at: data.generated_at || new Date().toISOString(), count: models.reduce((n, m) => n + m.units.length, 0), models };

  let prev = null;
  try { if (existsSync(out)) prev = JSON.parse(readFileSync(out, 'utf8')); } catch {}
  if (prev && JSON.stringify(prev.models) === JSON.stringify(models)) {
    console.log(`קונפיגורטור: אין שינוי (${models.length} דגמים, ${payload.count} רכבים).`);
    return true;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(payload, null, 2) + '\n');
  console.log(`קונפיגורטור: נכתבו ${models.length} דגמים, ${payload.count} רכבים ל-data/configurator.json`);
  return true;
}
