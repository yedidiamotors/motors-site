#!/usr/bin/env node
/**
 * מושך את גיליון המלאי (CSV מ-n8n או מגוגל), מנרמל אותו,
 * מוריד וממיר את תמונות הרכבים, וכותב data/inventory.json —
 * החוזה היחיד שהאתר קורא.
 *
 * כשנחליף מקור ל-Supabase, רק הקובץ הזה משתנה. האתר לא נוגע.
 *
 * הרצה: SHEET_CSV_URL="https://.../webhook/inventory.csv" YM_PROXY_KEY="..." node scripts/sync-inventory.mjs
 * (המפתח נשלח בכותרת X-YM-Key. תאימות לאחור: בלי YM_PROXY_KEY נקרא ?key= מתוך SHEET_CSV_URL.)
 */

import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { processImages, processSiteImages, imageProxyBase, authHeaders, proxyKeyFromEnv, stripKey } from './images.mjs';
import { buildSeo } from './seo.mjs';
import { buildShareImages } from './share.mjs';
import { buildConfigurator } from './configurator.mjs';
import { buildConfiguratorSeo } from './configurator-seo.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'data/inventory.json');

const SHEET_CSV_URL = process.env.SHEET_CSV_URL;
if (!SHEET_CSV_URL) {
  console.error('חסר SHEET_CSV_URL. הגדר אותו כ-repository variable ב-GitHub.');
  process.exit(1);
}

/* ---------- CSV ---------- */

function parseCSV(text) {
  // מסיר BOM
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

/* ---------- מיפוי כותרות ---------- */

const HEADERS = {
  id:          ['מזהה', 'id', 'vin', 'קוד'],
  make:        ['יצרן', 'make', 'מותג'],
  model:       ['דגם', 'model'],
  year:        ['שנה', 'שנת יצור', 'שנתון', 'year'],
  trim:        ['גימור', 'רמת גימור', 'trim'],
  color:       ['צבע', 'color'],
  km:          ['קילומטראז׳', 'קילומטראז', 'ק"מ', 'קמ', 'km', 'mileage'],
  price:       ['מחיר', 'price'],
  currency:    ['מטבע', 'currency'],
  status:      ['סטטוס', 'status', 'מצב'],
  condition:   ['מצב הרכב', 'חדש/יד שנייה', 'condition'],
  engine:      ['מנוע', 'engine'],
  drivetrain:  ['הנעה', 'drivetrain'],
  // מפרט שמפוענח ממספר השלדה ב-n8n (NHTSA vPIC), 11/09/2026
  series:      ['סדרה', 'series'],
  fuel:        ['דלק', 'סוג דלק', 'fuel'],
  transmission:['תיבת הילוכים', 'תיבה', 'transmission'],
  body:        ['מרכב', 'סוג מרכב', 'body'],
  doors:       ['דלתות', 'doors'],
  gvwr:        ['משקל כולל', 'gvwr'],
  plant:       ['ארץ ייצור', 'plant', 'country'],
  specSource:  ['מקור מפרט', 'spec source'],
  seats:       ['מושבים', 'seats'],
  safety:      ['אבזור בטיחות', 'בטיחות', 'safety'],
  features:    ['אביזרים', 'תוספות', 'features'],
  description: ['תיאור', 'description', 'הערות'],
  images:      ['תמונות', 'images', 'קישורי תמונות', 'תמונה'],
  publish:     ['הצג', 'הצג באתר', 'פרסום', 'publish', 'show'],
  // פרטים שסומנו בפאנל כמידע פנימי — לא מוצגים באתר (28/11/2026). מפתחות באנגלית, מופרדים ברווח.
  hidden:      ['הסתר', 'hidden'],
};

const norm = s => String(s ?? '').trim().toLowerCase().replace(/[\s_]+/g, '');

function buildIndex(headerRow) {
  const idx = {};
  headerRow.forEach((raw, i) => {
    const h = norm(raw);
    for (const [key, aliases] of Object.entries(HEADERS)) {
      if (idx[key] !== undefined) continue;
      if (aliases.some(a => norm(a) === h)) idx[key] = i;
    }
  });
  return idx;
}

/* ---------- נרמול ערכים ---------- */

const clean = v => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};

const toNumber = v => {
  const s = String(v ?? '').replace(/[^\d.\-]/g, '');
  if (s === '' || s === '-') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const TRUTHY = new Set(['כן', 'yes', 'true', '1', 'v', 'x', '✓', 'כ']);
const isTrue = v => TRUTHY.has(String(v ?? '').trim().toLowerCase());

const STATUS = {
  'זמין': 'available', 'במלאי': 'available', 'available': 'available',
  'בדרך': 'in_transit', 'בהזמנה': 'in_transit', 'בשילוח': 'in_transit', 'intransit': 'in_transit',
  'נמכר': 'sold', 'sold': 'sold',
};
const toStatus = v => STATUS[norm(v)] ?? (clean(v) ? 'available' : 'available');

const splitList = v =>
  String(v ?? '')
    .split(/[,\n;|]+/)
    .map(s => s.trim())
    .filter(Boolean);

/* ---------- תמונות: מזהי קבצים בדרייב ---------- */

function driveId(raw) {
  const s = String(raw).trim();
  const m0 = s.match(/^drive:([a-zA-Z0-9_-]{20,})$/);
  if (m0) return m0[1];
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{20,})/,
    /[?&]id=([a-zA-Z0-9_-]{20,})/,
    /\/d\/([a-zA-Z0-9_-]{20,})/,
  ];
  for (const p of patterns) {
    const m = s.match(p);
    if (m) return m[1];
  }
  return null;
}

/* ---------- ראשי ---------- */

const res = await fetch(proxyKeyFromEnv() ? stripKey(SHEET_CSV_URL) : SHEET_CSV_URL, { redirect: 'follow', headers: authHeaders() });
if (!res.ok) {
  console.error(`שגיאה במשיכת הגיליון: ${res.status} ${res.statusText}`);
  process.exit(1);
}
const csvText = await res.text();
// הגנה: אם המקור הוחלף/נפרץ ומחזיר משהו אחר לגמרי — לא נוגעים באתר
if (csvText.length > 5 * 1024 * 1024 || /^\s*<(!doctype|html)/i.test(csvText)) {
  console.error('התשובה מהמקור לא נראית כמו CSV של מלאי (גדולה מדי או HTML). לא נכתב דבר.');
  process.exit(1);
}
const rows = parseCSV(csvText);
if (rows.length < 2) {
  console.error('הגיליון ריק או מכיל שורת כותרות בלבד.');
  process.exit(1);
}

const idx = buildIndex(rows[0]);
const missing = ['make', 'model'].filter(k => idx[k] === undefined);
if (missing.length) {
  console.error(`חסרות עמודות חובה בגיליון: ${missing.join(', ')} (יצרן, דגם)`);
  process.exit(1);
}

const get = (row, key) => (idx[key] === undefined ? null : clean(row[idx[key]]));

const vehicles = [];
const skipped = [];

rows.slice(1).forEach((row, i) => {
  const make = get(row, 'make');
  const model = get(row, 'model');
  const lineNo = i + 2;

  if (!make || !model) { skipped.push({ line: lineNo, reason: 'חסר יצרן או דגם' }); return; }
  if (idx.publish !== undefined && !isTrue(row[idx.publish])) {
    skipped.push({ line: lineNo, reason: 'לא מסומן להצגה' });
    return;
  }

  const imageIds = [...new Set(splitList(get(row, 'images')).map(driveId).filter(Boolean))];
  const year = toNumber(get(row, 'year'));

  // המזהה הופך לשם תיקייה ברפו (assets/vehicles/<id>, stock/<id>) — רק תווים בטוחים
  const safeId = String(get(row, 'id') || `${make}-${model}-${year ?? 'x'}-${lineNo}`)
    .replace(/\s+/g, '-').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  if (!safeId) { skipped.push({ line: lineNo, reason: 'מזהה לא תקין' }); return; }

  vehicles.push({
    id: safeId,
    make,
    model,
    year: year && year > 1950 && year < 2100 ? year : null,
    trim: get(row, 'trim'),
    color: get(row, 'color'),
    km: toNumber(get(row, 'km')),
    price: toNumber(get(row, 'price')),
    currency: (get(row, 'currency') || 'ILS').toUpperCase(),
    status: toStatus(get(row, 'status')),
    condition: get(row, 'condition'),
    engine: get(row, 'engine'),
    drivetrain: get(row, 'drivetrain'),
    series: get(row, 'series'),
    fuel: get(row, 'fuel'),
    transmission: get(row, 'transmission'),
    body: get(row, 'body'),
    doors: toNumber(get(row, 'doors')),
    gvwr: get(row, 'gvwr'),
    plant: get(row, 'plant'),
    seats: toNumber(get(row, 'seats')),
    safety: mergeAirbags(splitList(get(row, 'safety'))),
    spec_source: get(row, 'specSource') || null,
    // "תקינה קנדית/פדרלית" היא מידע פנימי — לא מוצג ללקוחות (ידידיה, 11/09/2026)
    features: splitList(get(row, 'features')).filter(f => !/^תקינה/.test(f)),
    description: get(row, 'description'),
    imageIds,
    images: [],
    // לשימוש פנימי בלבד — נמחק לפני הכתיבה ל-inventory.json (ראו applyHidden)
    _hide: new Set(String(get(row, 'hidden') || '').toLowerCase().split(/[\s,;|]+/).filter(Boolean)),
  });
});

// "כריות אוויר: קדמיות, צד, וילון" מגיע כפריט אחד עם פסיקים — splitList מפרק אותו; מאחדים בחזרה
function mergeAirbags(list) {
  const out = [];
  let inBags = false;
  for (const item of list) {
    if (/^כריות אוויר/.test(item)) { out.push(item); inBags = true; continue; }
    if (inBags && /^(קדמיות|צד|וילון|ברכיים)$/.test(item)) { out[out.length - 1] += ', ' + item; continue; }
    inBags = false; out.push(item);
  }
  return out;
}

/* ---------- אבזור לפי גימור + איחוד זהים ---------- */

function applyTrimEquipment(list) {
  const path = resolve(ROOT, 'data/trim-equipment.json');
  if (!existsSync(path)) return;
  let entries = [];
  try { entries = JSON.parse(readFileSync(path, 'utf8')).entries || []; } catch (e) { console.log('trim-equipment.json לא נקרא: ' + e.message); return; }
  const up = s => String(s ?? '').toUpperCase().trim();
  let hit = 0;
  for (const v of list) {
    // "AT4 20" / "Denali 24" — GM מקודד את גודל החישוקים בשם הגימור
    const m = up(v.trim).match(/^(.*?)\s+(1[7-9]|2[0-6])$/);
    const trimBase = m ? m[1] : up(v.trim);
    if (m) { v.wheels_in = Number(m[2]); v.trim_raw = v.trim; v.trim = m[1].trim() ? v.trim.replace(/\s+\d+$/, '') : v.trim; }
    const e = entries.find(e => {
      const mt = e.match || {};
      if (mt.make && !new RegExp(mt.make, 'i').test(up(v.make))) return false;
      if (mt.model && !new RegExp(mt.model, 'i').test(up(v.model))) return false;
      if (mt.trim && !new RegExp(mt.trim, 'i').test(trimBase)) return false;
      return true;
    });
    if (!e) continue;
    const variant = (e.variants || {})[trimBase] || null;
    // גרסת סוללה לפי שם הדגם בגיליון (ER/MR), וחבילות (PLUS/PREMIUM) שמופיעות בשם הדגם
    const mv = (e.model_variants || []).find(x => new RegExp(x.match, 'i').test(up(v.model))) || null;
    let equipment = (mv && mv.standard) || (variant && variant.standard) || e.standard || [];
    for (const [word, lines] of Object.entries(e.packages || {})) {
      if (new RegExp('\\b' + word + '\\b', 'i').test(up(v.model))) equipment = equipment.concat(lines);
    }
    v.equipment = equipment;
    v.perf = Object.assign({}, e.perf || {}, (variant && variant.perf) || {}, (mv && mv.perf) || {});
    v.equipment_slug = e.slug;
    hit++;
  }
  console.log(`אבזור לפי גימור: ${hit}/${list.length} רכבים הותאמו.`);
}

// אלעד (23/10/2026): "מלאי הרכבים צריך להיות אחד מכל דגם. אם הצבע משתנה אז רק להוסיף שהוא
// מגיע בכמה צבעים, ואילו תוספות או שינויים קיימים." — מרחיב את כלל 11/09 (אותו רכב באותו צבע).
// דגם = יצרן + שנה + רמת גימור (equipment_slug מ-trim-equipment.json); בלי התאמה — יצרן+דגם+שנה+גימור.
// רק רכבים חדשים; יד שנייה נשארת פרטנית (כל רכב שונה — ק״מ, יד, מצב).
const RANK = { available: 0, in_transit: 1, sold: 2 };
const bestStatus = ms => ms.map(m => m.status).sort((a, b) => (RANK[a] ?? 9) - (RANK[b] ?? 9))[0];
const up = s => String(s ?? '').toUpperCase().trim();
const words = s => String(s ?? '').trim().split(/\s+/).filter(w => w && !/^20\d\d$/.test(w));

const hides = (m, key) => !!(m._hide && m._hide.has(key));

// פרטים שסומנו בפאנל כמידע פנימי (עמודת "הסתר") מוסרים מהכרטיס הציבורי.
// נעשה אחרי האיחוד לפי דגם, כדי שהסתרה לא תשנה לאיזה כרטיס היחידה שייכת.
// צבע, תוספות ותיאור הם פר-יחידה (מטופלים גם בתוך groupByModel); שאר הפרטים — ברמת הכרטיס.
const CARD_FIELDS = ['series', 'engine', 'drivetrain', 'fuel', 'transmission', 'body', 'doors', 'seats', 'gvwr', 'plant'];
function applyHidden(cards, units) {
  let n = 0;
  for (const v of cards) {
    const own = v._hide || new Set();
    const card = v._hideCard || own;
    if (card.size) n++;
    for (const k of CARD_FIELDS) if (card.has(k)) v[k] = null;
    if (card.has('safety')) v.safety = [];
    if (card.has('equipment')) delete v.equipment;
    if (!v.merged_ids) {
      if (own.has('color')) v.color = null;
      if (own.has('features')) v.features = [];
      if (own.has('description')) v.description = null;
    }
  }
  for (const v of [...cards, ...units]) { delete v._hide; delete v._hideCard; }
  if (n) console.log(`פרטים פנימיים: הוסרו פרטים מ-${n} כרטיסים לפי הסימון בפאנל.`);
}

function groupByModel(list) {
  const groups = new Map();
  const out = [];
  for (const v of list) {
    const isNew = /חדש/.test(v.condition || '') && !/^TI-/.test(v.id);
    if (!isNew) { out.push(v); continue; }
    const key = v.equipment_slug
      ? [up(v.make), v.year, v.equipment_slug].join('|')
      : [v.make, v.model, v.year, v.trim].map(up).join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(v);
  }
  for (const members of groups.values()) {
    members.sort((a, b) => a.id.localeCompare(b.id));
    const rep = members[0];               // המזהה הקטן — יציב כל עוד הרכב בגיליון
    if (members.length > 1) {
      // יחידות שנמכרו לא קובעות צבעים/גרסאות כל עוד יש יחידה פתוחה
      const open = members.filter(m => m.status !== 'sold');
      const shown = open.length ? open : members;

      // שם הדגם = המילים המשותפות לכל היחידות; מה שנשאר בכל יחידה = הגרסה שלה
      const common = words(rep.model).filter(w => members.every(m => words(m.model).map(up).includes(up(w))));
      const commonUp = new Set(common.map(up));
      const origModel = new Map(members.map(m => [m, m.model]));
      const trims = [...new Set(members.map(m => m.trim).filter(Boolean))];
      rep.trim = trims.length === 1 ? trims[0] : null;

      const colors = new Map();
      const variants = new Map();
      for (const m of shown) {
        // יחידה שהצבע שלה סומן בפאנל כמידע פנימי לא נכנסת לרשימת הצבעים
        if (!hides(m, 'color')) {
          const c = (m.color || '').trim() || 'לא צוין';
          if (!colors.has(c)) colors.set(c, []);
          colors.get(c).push(m);
        }
        const label = words(origModel.get(m)).filter(w => !commonUp.has(up(w))).join(' ') || (trims.length > 1 ? m.trim : '') || '';
        if (!label) continue;
        if (!variants.has(label)) variants.set(label, []);
        variants.get(label).push(m);
      }
      // שם גרסה קריא: "PREMIUM PACKAGE ER" → "Premium · סוללה מוגדלת (ER)"
      const pretty = l => l.replace(/\bPACKAGE\b/i, '').replace(/\s+/g, ' ').trim()
        .split(' ').map(w => /^ER$/i.test(w) ? 'סוללה מוגדלת (ER)' : /^MR$/i.test(w) ? 'סוללה רגילה (MR)'
          : /^[A-Z]{3,}$/.test(w) ? w[0] + w.slice(1).toLowerCase() : w).join(', ');
      rep.colors = [...colors].map(([name, ms]) => ({ name, units: ms.length, status: bestStatus(ms) }));
      rep.variants = variants.size > 1 || (variants.size === 1 && members.length > [...variants.values()][0].length)
        ? [...variants].map(([label, ms]) => ({ label: pretty(label), colors: [...new Set(ms.filter(m => !hides(m, 'color')).map(m => m.color).filter(Boolean))], status: bestStatus(ms) }))
        : [];
      rep.model = common.length ? common.join(' ') : rep.model;
      rep.color = rep.colors.length > 1 ? `מגיע ב-${rep.colors.length} צבעים` : rep.colors[0]?.name || null;

      // תוספות: מה שיש בכל היחידות — features; מה שיש רק בחלק — features_some
      const withFeatures = shown.filter(m => !hides(m, 'features'));
      const all = withFeatures.map(m => new Set(m.features || []));
      const union = [...new Set(withFeatures.flatMap(m => m.features || []))];
      rep.features = union.filter(f => all.every(s => s.has(f)));
      rep.features_some = union.filter(f => !all.every(s => s.has(f)));

      // טווח שונה בין גרסאות סוללה — מציגים את המקסימום ("עד כ־…")
      const ranges = shown.map(m => m.perf && m.perf.range_km).filter(Boolean);
      if (ranges.length) rep.perf = Object.assign({}, rep.perf, { range_km: Math.max(...ranges) });
      rep.units = members.length;
      rep.units_available = members.filter(m => m.status === 'available').length;
      rep.status = bestStatus(members);
      rep.km = null;
      rep.images = [...new Set([...open, ...members].flatMap(m => m.images || []))];
      rep.description = members.map(m => hides(m, 'description') ? null : m.description).find(Boolean) || null;
      // פרט כללי (מנוע, משקל...) שסומן כפנימי באחת היחידות — מוסתר בכרטיס המשותף
      rep._hideCard = new Set(members.flatMap(m => [...(m._hide || [])]));
      rep.merged_ids = members.slice(1).map(m => m.id);
    }
    out.push(rep);
  }
  const merged = list.length - out.length;
  if (merged) console.log(`איחוד לפי דגם: ${merged} יחידות אוחדו לתוך ${[...groups.values()].filter(g => g.length > 1).length} כרטיסים.`);
  return out;
}

/* ---------- המרת התמונות ואחסונן ברפו ---------- */

const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;
const prevImages = new Map((prev?.vehicles || []).map(v => [v.id, v.images || []]));

const processed = await processImages({
  root: ROOT,
  vehicles,
  proxyBase: imageProxyBase(SHEET_CSV_URL),
});

// תמונות העיצוב של האתר (מימון, יד שנייה, אולם...) — מתיקיית "תמונות אתר/אתר"
await processSiteImages({ root: ROOT, proxyBase: imageProxyBase(SHEET_CSV_URL) });

for (const v of vehicles) {
  // אם שלב התמונות לא רץ, לא מוחקים את מה שכבר קיים ברפו
  v.images = processed ? (processed[v.id] || []) : (prevImages.get(v.id) || []);
  delete v.imageIds;
}

/* ---------- אבזור לפי רמת גימור (data/trim-equipment.json) ---------- */

applyTrimEquipment(vehicles);

/* ---------- איחוד לפי דגם (ראו groupByModel) ---------- */
// ידידיה (11/09/2026): "אם יש את אותו הרכב מספר פעמים במלאי באותו הצבע מספיק שהוא יופיע פעם אחת,
// וברגע שייגמר נרשום נמכר. הרכב הוא אותו הרכב." — רק לרכבים חדשים; יד שנייה נשארת פרטנית.
// המזהה של הקבוצה הוא הקטן מבין המזהים (יציב כל עוד הרכב בגיליון), התמונות מאוחדות,
// והסטטוס: זמין אם יש אחד זמין → בדרך אם יש אחד בדרך → אחרת נמכר.
// אלעד (23/10/2026): הורחב לכרטיס אחד לכל דגם — צבעים, גרסאות ותוספות מוצגים בכרטיס.
const publicVehicles = groupByModel(vehicles);
applyHidden(publicVehicles, vehicles);

// תמונת מודעה 1200×630 לכל רכב (og:image לוואטסאפ/פייסבוק + קובץ להורדה)
try { buildShareImages({ root: ROOT, vehicles: publicVehicles }); } catch (e) { console.log('תמונות מודעה דולגו: ' + e.message); }

const payload = {
  updated_at: new Date().toISOString(),
  source: 'google-sheet',
  count: publicVehicles.length,
  units: vehicles.length,
  vehicles: publicVehicles,
};

mkdirSync(dirname(OUT), { recursive: true });

// אם המלאי לא השתנה, שומרים על חותמת הזמן הקודמת — אחרת כל הרצה
// הייתה מייצרת sitemap ו-llms.txt חדשים ו-commit מיותר כל חצי שעה.
const unchanged = prev && JSON.stringify(prev.vehicles) === JSON.stringify(payload.vehicles);
if (unchanged) payload.updated_at = prev.updated_at;

// עמודי הרכבים, ה-sitemap ו-llms.txt נבנים בכל הרצה, גם כשאין שינוי —
// כך שינוי בתבנית מתפשט לכל העמודים בלי להמתין לשינוי במלאי.
buildSeo({ root: ROOT, payload });

// "בנה לך רכב" (11/12/2026): data/configurator.json מהמערכת. כישלון לא מפיל את הבנייה.
await buildConfigurator({ root: ROOT, vehicles });
// עמוד לכל דגם, רשימה סטטית ב-/stock/, sitemap ו-llms.txt — כדי שגוגל ומנועי AI יראו את הקונפיגורטור
try { buildConfiguratorSeo(ROOT); } catch (e) { console.log('SEO לקונפיגורטור דולג: ' + e.message); }

const next = JSON.stringify(payload, null, 2) + '\n';
if (unchanged) {
  console.log(`אין שינוי במלאי (${publicVehicles.length} רכבים, ${vehicles.length} יחידות).`);
  process.exit(0);
}

writeFileSync(OUT, next);
console.log(`נכתבו ${vehicles.length} רכבים ל-data/inventory.json`);
if (skipped.length) {
  console.log(`דולגו ${skipped.length} שורות:`);
  skipped.slice(0, 20).forEach(s => console.log(`  שורה ${s.line}: ${s.reason}`));
}
