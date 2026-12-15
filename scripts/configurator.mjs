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

import { writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { authHeaders, proxyKeyFromEnv, stripKey } from './images.mjs';

const ORDER = { stock: 0, transit: 1, ordered: 2 };
const ADDON_CATS = new Set(['wheels', 'tires', 'accessory', 'protection', 'other']);

/* תוספות ושדרוגים שמנהל המכירות משייך בפאנל (site_addons). רק שדות מוכרים, רק קישורי https. */
export function cleanAddons(list) {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || typeof a !== 'object') continue;
    const id = String(a.id || '').trim();
    const name = String(a.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!/^[0-9a-f-]{36}$/i.test(id) || name.length < 2 || !ADDON_CATS.has(a.cat)) continue;
    const x = { id, cat: a.cat, name };
    if (a.make) x.make = String(a.make).trim();
    if (a.model) x.model = String(a.model).trim();
    if (a.desc) x.desc = String(a.desc).replace(/\s+/g, ' ').trim().slice(0, 400);
    if (typeof a.img === 'string' && /^https:\/\/[^\s"'<>]+$/.test(a.img)) x.img = a.img;
    out.push(x);
  }
  return out;
}

/* לוגואים של מותגים שהועלו לרפו (assets/brands/<slug>.svg|png|webp). רק מה שקיים — בלי בקשות 404. */
export function brandLogos(root) {
  const dir = resolve(root, 'assets/brands');
  const logos = {};
  if (!existsSync(dir)) return logos;
  for (const f of readdirSync(dir).sort()) {
    const m = f.match(/^([a-z0-9-]+)\.(svg|png|webp)$/);
    if (m && !logos[m[1]]) logos[m[1]] = '/assets/brands/' + f;
  }
  return logos;
}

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
  // ללקוח לא חושפים כמויות (החלטת אלעד 14/12): יחידות זהות מאוחדות לתצורה אחת, בלי מזהה רכב,
  // ובמקום ספירה — רק אילו סטטוסים קיימים (avail). הספירה נשארת פנימית, למיון בלבד.
  const models = [...by.values()].map(m => {
    const stockN = m.units.filter(u => u.status === 'stock').length, total = m.units.length;
    const cfg = new Map();
    for (const u of m.units) {
      const k = JSON.stringify([u.year, u.trim, u.battery, u.pkg, u.ext, u.int, u.extras]);
      const c = cfg.get(k);
      if (!c) { const { sid, ...rest } = u; cfg.set(k, rest); continue; }
      if (ORDER[u.status] < ORDER[c.status]) c.status = u.status;
      if (!c.img && u.img) c.img = u.img;
    }
    const units = [...cfg.values()].sort((a, b) => ORDER[a.status] - ORDER[b.status] || String(a.trim).localeCompare(String(b.trim)) || String(a.ext).localeCompare(String(b.ext)));
    const out = { key: m.key, make: m.make, model: m.model, units };
    out.avail = Object.keys(ORDER).filter(s => units.some(u => u.status === s));
    out.years = [...new Set(units.map(u => u.year).filter(Boolean))].sort();
    out.colors = [...new Set(units.map(u => u.ext).filter(Boolean))];
    const withImg = units.find(u => u.img);
    out.image = withImg ? withImg.img : null;
    Object.defineProperty(out, '_rank', { value: [stockN, total], enumerable: false });
    return out;
  });
  // הכי זמין קודם (פנימי): יותר רכבים באולם, ואז סך הכל
  models.sort((a, b) => b._rank[0] - a._rank[0] || b._rank[1] - a._rank[1] || a.make.localeCompare(b.make));
  return models;
}

// צילום שהועלה לדגם בתיקיית "תמונות אתר/אתר" (קובץ "דגם <מותג> <דגם>") — קודם לצילומי היחידות
export function applyModelPhotos(models, root) {
  let map = {};
  try { map = JSON.parse(readFileSync(resolve(root, 'data/site-images.json'), 'utf8')); } catch {}
  for (const m of models) {
    const e = map['model-' + m.key];
    if (e && e.path && existsSync(resolve(root, '.' + e.path))) m.image = e.path;
  }
  return models;
}

// תמונה בלי רקע (scripts/cutout.py) קודמת למקור כשהיא קיימת על הדיסק
export function applyCutouts(models, root) {
  const cut = img => {
    if (!img || !img.endsWith('.webp') || img.endsWith('.cut.webp')) return img;
    const c = img.slice(0, -5) + '.cut.webp';
    return existsSync(resolve(root, '.' + c)) ? c : img;
  };
  for (const m of models) {
    m.image = cut(m.image);
    for (const u of m.units) if (u.img) u.img = cut(u.img);
  }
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
  applyModelPhotos(models, root);
  applyCutouts(models, root);
  const addons = cleanAddons(data.addons);
  const logos = brandLogos(root);
  const payload = { updated_at: data.generated_at || new Date().toISOString(), models, addons, logos };

  let prev = null;
  try { if (existsSync(out)) prev = JSON.parse(readFileSync(out, 'utf8')); } catch {}
  if (prev && JSON.stringify([prev.models, prev.addons || [], prev.logos || {}]) === JSON.stringify([models, addons, logos])) {
    console.log(`קונפיגורטור: אין שינוי (${models.length} דגמים).`);
    return true;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(payload, null, 2) + '\n');
  console.log(`קונפיגורטור: נכתבו ${models.length} דגמים ל-data/configurator.json`);
  return true;
}
