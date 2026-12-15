// אחרי scripts/cutout.py: מעדכן את data/configurator.json להשתמש בתמונות בלי רקע שנוצרו עכשיו,
// בלי למשוך שוב את כל המלאי.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyCutouts, applyModelPhotos } from './configurator.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = resolve(root, 'data/configurator.json');
const before = readFileSync(file, 'utf8');
const data = JSON.parse(before);
applyModelPhotos(data.models || [], root);
applyCutouts(data.models || [], root);
const after = JSON.stringify(data, null, 2) + '\n';
if (after !== before) { writeFileSync(file, after); console.log('configurator.json עודכן לתמונות בלי רקע.'); }
else console.log('אין תמונות נקיות חדשות.');
