"""ניקוי רקע לתמונות "בנה לך רכב".

לכל תמונה ש-data/configurator.json מפנה אליה (assets/vehicles/...webp) נוצרת גרסה
בלי רקע לצדה: X.cut.webp (שקוף, חתוך סביב הרכב) ו-X.cut@600.webp.
זה לא AI יוצר: מודל פילוח (BiRefNet דרך rembg) רק מפריד את הרכב מהרקע,
והרכב עצמו נשאר כפי שצולם. scripts/configurator.mjs מעדיף את הגרסה הנקייה אם קיימת.

תמונה שהפילוח שלה נראה חשוד (רכב קטן מדי או "רקע" כמעט ריק) לא נשמרת,
ונרשמת ב-data/cutout-skip.json כדי לא לנסות שוב. אפשר להוסיף לשם גם ידנית.
"""
import json, os, sys, time
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.path.join(ROOT, 'data', 'configurator.json')
SKIP = os.path.join(ROOT, 'data', 'cutout-skip.json')
MAX_PER_RUN = int(os.environ.get('CUTOUT_MAX', '30'))
MODEL = os.environ.get('CUTOUT_MODEL', 'birefnet-general-lite')


def cut_path(rel):
    return rel[:-5] + '.cut.webp'


def wanted():
    d = json.load(open(CFG, encoding='utf-8'))
    out = []
    for m in d.get('models', []):
        for p in [m.get('image')] + [u.get('img') for u in m.get('units', [])]:
            if not p or not (p.startswith('/assets/vehicles/') or p.startswith('/assets/site/model-')) or not p.endswith('.webp'):
                continue
            if p.endswith('.cut.webp'):
                p = p[:-9] + '.webp'
            if p not in out:
                out.append(p)
    return out


def main():
    skip = json.load(open(SKIP, encoding='utf-8')) if os.path.exists(SKIP) else []
    todo = [p for p in wanted()
            if p not in skip
            and os.path.exists(ROOT + p)
            and not os.path.exists(ROOT + cut_path(p))]
    if not todo:
        print('ניקוי רקע: אין תמונות חדשות.')
        return
    from rembg import remove, new_session
    session = new_session(MODEL)
    done = 0
    for p in todo[:MAX_PER_RUN]:
        t = time.time()
        im = Image.open(ROOT + p).convert('RGB')
        cut = remove(im, session=session, post_process_mask=True)
        a = cut.split()[3]
        box = a.point(lambda v: 255 if v > 24 else 0).getbbox()
        cover = sum(a.histogram()[129:]) / (im.width * im.height)
        if not box or cover < 0.08 or cover > 0.92:
            print(f'  דולג (פילוח חשוד, כיסוי {cover:.0%}): {p}')
            skip.append(p)
            continue
        pad = int(max(box[2] - box[0], box[3] - box[1]) * 0.04)
        box = (max(0, box[0] - pad), max(0, box[1] - pad), min(im.width, box[2] + pad), min(im.height, box[3] + pad))
        cut = cut.crop(box)
        out = ROOT + cut_path(p)
        cut.save(out, 'WEBP', quality=88, method=4)
        small = cut.copy()
        small.thumbnail((600, 600))
        small.save(out[:-5] + '@600.webp', 'WEBP', quality=85, method=4)
        done += 1
        print(f'  נוקה ({time.time() - t:.1f}s): {p}')
    with open(SKIP, 'w', encoding='utf-8') as f:
        json.dump(sorted(set(skip)), f, ensure_ascii=False, indent=1)
    print(f'ניקוי רקע: {done} תמונות חדשות, {max(0, len(todo) - MAX_PER_RUN)} ממתינות לריצה הבאה.')


if __name__ == '__main__':
    sys.exit(main())
