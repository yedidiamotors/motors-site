/**
 * "בנה לך רכב" מול גוגל ומנועי AI (11/12/2026).
 * הקונפיגורטור עצמו הוא JS, ולכן סורק שלא מריץ JS (רוב סורקי ה-AI) לא היה רואה כלום.
 * כאן נבנה מ-data/configurator.json תוכן HTML אמיתי:
 *   • עמוד לכל דגם: /stock/m/<דגם>/ — כותרת, תיאור, גרסאות, צבעים, תוספות, זמינות, JSON-LD (Car + BreadcrumbList + FAQPage),
 *     וכפתור שפותח את הקונפיגורטור על הדגם.
 *   • רשימה סטטית של הדגמים בתוך /stock/ (בין סמני ym:cfg) ו-ItemList ב-head (ym:cfgld).
 *   • הדגמים נוספים ל-sitemap.xml ול-llms.txt.
 * אותו מידע בדיוק שהגולש רואה — לא הסוואה. בלי מחירים (החלטת אלעד).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { SITE, BIZ, dealerLd } from './seo.mjs';

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ldJson = o => JSON.stringify(o).replace(/</g, '\\u003c');
const STATUS = { stock: ['מחכה באולם', 'מחכים באולם'], transit: ['בדרך אלינו', 'בדרך אלינו'], ordered: ['הוזמן מהיצרן', 'הוזמנו מהיצרן'] };
const BAT = { MR: 'סוללה רגילה (MR)', ER: 'סוללה מוגדלת (ER)' };

export const modelUrl = m => `${SITE}/stock/m/${encodeURIComponent(m.key)}/`;
const uniq = a => [...new Set(a.filter(Boolean))];
const avail = c => ['stock', 'transit', 'ordered'].filter(s => c[s]).map(s => `${c[s]} ${STATUS[s][c[s] > 1 ? 1 : 0]}`).join(', ');

function facts(m) {
  const u = m.units;
  return {
    name: `${m.make} ${m.model}`,
    years: uniq(u.map(x => x.year)).sort(),
    trims: uniq(u.map(x => [x.trim, x.pkg].filter(Boolean).join(' '))),
    batteries: uniq(u.map(x => BAT[x.battery])),
    ext: uniq(u.map(x => x.ext)),
    int: uniq(u.map(x => x.int)),
    extras: uniq(u.flatMap(x => x.extras || [])),
    total: u.length,
    availability: avail(m.counts),
  };
}

function description(f) {
  return [
    `${f.name} ${f.years.join('/')} במלאי ידידיה מוטורס, קרית אתא: ${f.availability}.`,
    f.trims.length ? `גרסאות: ${f.trims.join(', ')}.` : '',
    f.ext.length ? `צבעים: ${f.ext.join(', ')}.` : '',
    'בנו את הרכב באתר וקבלו הצעה אישית.',
  ].filter(Boolean).join(' ');
}

function faq(f) {
  const qa = [
    [`האם ${f.name} זמין עכשיו בישראל?`, `כן. בידידיה מוטורס בקרית אתא יש כרגע ${f.availability}. המלאי מתעדכן אוטומטית מהמערכת.`],
    f.trims.length ? [`אילו גרסאות של ${f.name} יש במלאי?`, `${f.trims.join(', ')}.`] : null,
    f.ext.length ? [`באילו צבעים ${f.name} זמין?`, `צבעי חוץ: ${f.ext.join(', ')}.` + (f.int.length ? ` צבעי פנים: ${f.int.join(', ')}.` : '')] : null,
    [`כמה עולה ${f.name}?`, `המחיר נמסר בהצעה אישית לפי הגרסה, הצבע והתוספות שבוחרים. משאירים פרטים בעמוד "בנה לך רכב" או מתקשרים ל-${BIZ.landlineHe}.`],
  ].filter(Boolean);
  return qa;
}

function modelPage(m) {
  const f = facts(m);
  const url = modelUrl(m);
  const title = `${f.name} במלאי | בנה לך רכב | ${BIZ.name}`;
  const desc = description(f);
  const img = m.image ? SITE + m.image : `${SITE}/assets/design/og-default.jpg`;
  const qa = faq(f);
  const ld = [
    dealerLd(),
    { '@context': 'https://schema.org', '@type': 'Car', name: f.name, brand: { '@type': 'Brand', name: m.make }, model: m.model,
      vehicleModelDate: f.years.join('/'), color: f.ext.join(', ') || undefined, image: img, url, description: desc },
    // בלי offers: בלי מחיר Google מסמן AggregateOffer כשגוי. הזמינות כתובה בתיאור וב-FAQ.
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: BIZ.name, item: SITE + '/' },
      { '@type': 'ListItem', position: 2, name: 'בנה לך רכב', item: SITE + '/stock/' },
      { '@type': 'ListItem', position: 3, name: f.name, item: url }] },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: qa.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
  ];
  const row = (k, v) => v && v.length ? `<tr><th>${esc(k)}</th><td>${esc(Array.isArray(v) ? v.join(', ') : v)}</td></tr>` : '';
  const build = `/stock/?m=${encodeURIComponent(m.key)}`;
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta property="og:type" content="product">
<meta property="og:site_name" content="${esc(BIZ.name)}">
<meta property="og:locale" content="he_IL">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(img)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="/assets/fonts/fonts.css">
<script src="/assets/site.js" defer></script>
${ld.map(o => `<script type="application/ld+json">${ldJson(o)}</script>`).join('\n')}
<style>
  body{margin:0;background:#0b0b0c;color:#f5f5f3;font-family:"Heebo",system-ui,Arial,sans-serif;line-height:1.65}
  .wrap{max-width:900px;margin:0 auto;padding:0 20px}
  header{border-bottom:1px solid #2a2a2e;padding:18px 0}
  header a{color:#a1a1aa;text-decoration:none}
  nav.bc{font-size:13px;color:#8e8e96;margin:22px 0 6px}
  nav.bc a{color:#8e8e96}
  h1{font-size:clamp(28px,5vw,44px);font-weight:900;letter-spacing:-.02em;margin:4px 0 8px;line-height:1.15}
  .lead{color:#a1a1aa;font-size:17px;font-weight:300;margin:0 0 20px}
  .hero{border-radius:14px;overflow:hidden;background:#141416;margin:0 0 22px}
  .hero img{width:100%;display:block}
  .go{display:inline-block;background:#c9a227;color:#0b0b0c;font-weight:700;padding:13px 22px;border-radius:10px;text-decoration:none;margin:4px 0 26px}
  .go:hover{background:#ddb838}
  table{width:100%;border-collapse:collapse;margin:0 0 28px;font-size:15px}
  th,td{text-align:start;padding:10px 0;border-bottom:1px solid #2a2a2e;vertical-align:top}
  th{color:#a1a1aa;font-weight:400;width:32%}
  h2{font-size:22px;margin:28px 0 10px}
  dl dt{font-weight:700;margin-top:14px} dl dd{margin:4px 0 0;color:#c9c9cf}
  footer{border-top:1px solid #2a2a2e;margin-top:40px;padding:24px 0;color:#8e8e96;font-size:14px}
</style>
</head>
<body>
<header><div class="wrap"><a href="/"><b>ידידיה מוטורס</b></a> · <a href="/stock/">בנה לך רכב</a></div></header>
<main class="wrap">
  <nav class="bc" aria-label="פירורי לחם"><a href="/">דף הבית</a> › <a href="/stock/">בנה לך רכב</a> › ${esc(f.name)}</nav>
  <h1>${esc(f.name)} ${esc(f.years.join('/'))}</h1>
  <p class="lead">${esc(f.availability)}. בוחרים גרסה, צבע ותוספות, ורואים מיד מה מחכה לכם.</p>
  ${m.image ? `<div class="hero"><img src="${esc(m.image)}" alt="${esc(f.name)}" loading="lazy"></div>` : ''}
  <a class="go" href="${esc(build)}">בנו את ה-${esc(m.model)} שלכם ←</a>
  <table>
    ${row('יצרן', m.make)}${row('דגם', m.model)}${row('שנתון', f.years)}
    ${row('גרסאות במלאי', f.trims)}${row('סוללה', f.batteries)}
    ${row('צבעי חוץ', f.ext)}${row('צבעי פנים', f.int)}${row('תוספות שיש ברכבים', f.extras)}
    ${row('זמינות', f.availability)}${row('מחיר', 'בהצעה אישית')}
  </table>
  <h2>שאלות נפוצות</h2>
  <dl>${qa.map(([q, a]) => `<dt>${esc(q)}</dt><dd>${esc(a)}</dd>`).join('')}</dl>
</main>
<footer><div class="wrap">${esc(BIZ.name)} · ${esc(BIZ.street)}, ${esc(BIZ.city)} · ${esc(BIZ.landlineHe)} · ${esc(BIZ.hoursHe)}</div></footer>
</body>
</html>
`;
}

function replaceBetween(html, tag, body) {
  const start = `<!-- ym:${tag}:start -->`, end = `<!-- ym:${tag}:end -->`;
  const i = html.indexOf(start), j = html.indexOf(end);
  if (i < 0 || j < i) return html;
  return html.slice(0, i + start.length) + '\n' + body + '\n' + html.slice(j);
}

export function buildConfiguratorSeo(root) {
  const file = resolve(root, 'data/configurator.json');
  if (!existsSync(file)) return;
  const models = (JSON.parse(readFileSync(file, 'utf8')).models || []).filter(m => m.units && m.units.length);

  // עמודי הדגמים; דגם שירד מהמלאי — העמוד שלו נמחק
  const dir = resolve(root, 'stock/m');
  mkdirSync(dir, { recursive: true });
  const keep = new Set(models.map(m => m.key));
  for (const d of readdirSync(dir)) if (!keep.has(d)) rmSync(resolve(dir, d), { recursive: true, force: true });
  for (const m of models) {
    mkdirSync(resolve(dir, m.key), { recursive: true });
    const p = resolve(dir, m.key, 'index.html');
    const html = modelPage(m);
    if (!existsSync(p) || readFileSync(p, 'utf8') !== html) writeFileSync(p, html);
  }

  // /stock/: רשימה סטטית + ItemList
  const stock = resolve(root, 'stock/index.html');
  if (existsSync(stock)) {
    const html = readFileSync(stock, 'utf8');
    const list = `<section id="ym-cfg"><h2>${models.length} דגמים זמינים לבנייה</h2><ul>` + models.map(m => {
      const f = facts(m);
      return `<li><a href="/stock/m/${encodeURIComponent(m.key)}/">${esc(f.name)}</a> — ${esc([f.availability, f.trims.join(', '), f.ext.join(', ')].filter(Boolean).join(' · '))}</li>`;
    }).join('') + '</ul></section>';
    const itemList = { '@context': 'https://schema.org', '@type': 'ItemList', name: 'בנה לך רכב — דגמים במלאי ידידיה מוטורס', url: SITE + '/stock/',
      numberOfItems: models.length, itemListElement: models.map((m, i) => ({ '@type': 'ListItem', position: i + 1, url: modelUrl(m), name: `${m.make} ${m.model}` })) };
    let next = replaceBetween(html, 'cfg', list);
    next = replaceBetween(next, 'cfgld', `<script type="application/ld+json">${ldJson(itemList)}</script>`);
    if (next !== html) writeFileSync(stock, next);
  }

  // sitemap.xml (נבנה מחדש ב-seo.mjs בכל הרצה, ולכן מוסיפים כאן כל פעם)
  const sm = resolve(root, 'sitemap.xml');
  if (existsSync(sm)) {
    let x = readFileSync(sm, 'utf8');
    if (!x.includes('/stock/m/')) {
      const day = new Date().toISOString().slice(0, 10);
      const add = models.map(m => `  <url>\n    <loc>${modelUrl(m)}</loc>\n    <lastmod>${day}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`).join('\n');
      x = x.replace('</urlset>', add + '\n</urlset>');
      writeFileSync(sm, x);
    }
  }

  // llms.txt
  const ll = resolve(root, 'llms.txt');
  if (existsSync(ll)) {
    let t = readFileSync(ll, 'utf8');
    const mark = '\n## בנה לך רכב — דגמים במלאי ובדרך\n';
    if (t.includes(mark)) t = t.slice(0, t.indexOf(mark));
    t = t.replace(/\s*$/, '\n') + mark + '\nבעמוד ' + SITE + '/stock/ בוחרים דגם, גרסה, צבע ותוספות, ורואים אילו רכבים כאלה זמינים. מחירים נמסרים בהצעה אישית.\n\n' +
      models.map(m => { const f = facts(m); return `- [${f.name}](${modelUrl(m)}): ${[f.years.join('/'), f.availability, f.trims.length && 'גרסאות: ' + f.trims.join(', '), f.ext.length && 'צבעים: ' + f.ext.join(', '), f.extras.length && 'תוספות: ' + f.extras.join(', ')].filter(Boolean).join(' · ')}`; }).join('\n') + '\n';
    writeFileSync(ll, t);
  }
}
