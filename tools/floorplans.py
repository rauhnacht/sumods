"""Turn photos of the evacuation plans on the walls into floor maps.

Each building has a config in tools/floorplans/<building>.json and one photo per floor
next to it. For every floor the config gives the four inner corners of the courtyard
in the photo (so every floor lands on the same square and the floors line up), whether
the sign was hung upside down relative to the others, and where each room is: a point
inside it (the room is the space walled in around that point), a box or a polygon; a room
(or a whole floor) can carry a "kind", such as "lab", which the map marks.

Out come data/maps/<building>-<floor>.png, the walls as a transparent image the app
tints to the theme, and data/maps.json with every room's outline and label spot.

    pip install opencv-python-headless numpy
    python tools/floorplans.py            # every building
    python tools/floorplans.py fens --debug
"""
import json, sys, os
from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / 'tools' / 'floorplans'
OUT = ROOT / 'data' / 'maps'
K, DARK = 15, 110     # door-gap closing (px) and the darkest a wall pixel gets


def walls_of(rect, hatch):
    hsv = cv2.cvtColor(rect, cv2.COLOR_BGR2HSV)
    g = cv2.cvtColor(rect, cv2.COLOR_BGR2GRAY)
    w = (g < DARK).astype(np.uint8)
    # green escape routes (and the olive lab hatching): green well above red and blue. They run along
    # the corridors, so they don't split rooms, but they're left out of the drawing; the black walls
    # they touch stay. (Taken out before tracing rooms too, they open walls where routes cross exits.)
    px = rect.astype(np.int16)
    green = ((px[..., 1] - (px[..., 0] + px[..., 2]) / 2 > 10) & (g < 170)).astype(np.uint8)
    green = cv2.dilate(green, np.ones((3, 3), np.uint8))
    # diagonal hatching of the lab rooms: thin lines packed close together
    thick = cv2.morphologyEx(w, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    thin = w & (1 - thick)
    dens = cv2.blur(thin.astype(np.float32), (25, 25))
    w = np.where((dens > hatch) & (thin > 0), 0, w).astype(np.uint8)
    # text and icons: small dark blobs
    n, lab, st, _ = cv2.connectedComponentsWithStats(w, connectivity=8)
    small = [i for i in range(1, n) if st[i, 4] < 260 and max(st[i, 2], st[i, 3]) < 40]
    w[np.isin(lab, small)] = 0
    ink = w.copy()
    ink[(hsv[..., 1] > 90) & (hsv[..., 2] > 40)] = 0       # red signs
    ink[(green > 0) & (g > 45)] = 0
    blue = ((hsv[..., 0] > 100) & (hsv[..., 0] < 130) & (hsv[..., 1] > 120)).astype(np.uint8)
    n, lab, st, _ = cv2.connectedComponentsWithStats(blue, connectivity=8)
    pin = np.isin(lab, [i for i in range(1, n) if st[i, 4] > 300]).astype(np.uint8)
    ink[cv2.dilate(pin, np.ones((31, 31), np.uint8)) > 0] = 0  # the 'you are here' pin
    return w, ink


def build(name, debug=False):
    conf = json.loads((SRC / f'{name}.json').read_text())
    S = conf['size']; x0, y0, x1, y1 = conf['courtyard']
    dst = np.float32([[x0, y0], [x1, y0], [x0, y1], [x1, y1]])
    floors = []
    for fl in conf['floors']:
        im = cv2.imread(str(SRC / fl['photo']))
        M = cv2.getPerspectiveTransform(np.float32(fl['corners']), dst)
        rect = cv2.warpPerspective(im, M, (S, S), flags=cv2.INTER_CUBIC, borderValue=(255, 255, 255))
        w, ink = walls_of(rect, fl.get('hatch', 0.09))
        closed = cv2.dilate(w * 255, cv2.getStructuringElement(cv2.MORPH_RECT, (K, K)))
        n, lab = cv2.connectedComponents(255 - closed, connectivity=4)
        grow = cv2.getStructuringElement(cv2.MORPH_RECT, (K // 2 * 2 + 1,) * 2)
        rooms = {}
        for rn, spec in fl['rooms'].items():
            m = np.zeros((S, S), np.uint8)
            if 'at' in spec:
                for x, y in spec['at']:
                    i = lab[y, x]
                    if i: m[lab == i] = 255
                m = cv2.dilate(m, grow)
                m[w > 0] = 0
            elif 'box' in spec:
                a, b, c, d = spec['box']; m[b:d, a:c] = 255
            else:
                cv2.fillPoly(m, [np.int32(spec['poly'])], 255)
            if not m.any():
                print(f'  {fl["id"]} {rn}: nothing found', file=sys.stderr); continue
            rooms[rn] = m
        # what lies outside the rooms' bounds is the sign around the plan
        allm = np.zeros((S, S), np.uint8)
        for m in rooms.values(): allm |= m
        ys, xs = np.nonzero(allm)
        bx0, by0, bx1, by1 = max(0, xs.min() - 30), max(0, ys.min() - 30), min(S, xs.max() + 31), min(S, ys.max() + 31)
        keep = np.zeros((S, S), np.uint8); keep[by0:by1, bx0:bx1] = 1
        ink = ink * keep
        n2, lab2, st2, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
        ink[np.isin(lab2, [i for i in range(1, n2) if st2[i, 4] < 400])] = 0
        rot = fl.get('rotate', False)
        if rot:
            ink = ink[::-1, ::-1]; rooms = {k: v[::-1, ::-1] for k, v in rooms.items()}
            bx0, by0, bx1, by1 = S - bx1, S - by1, S - bx0, S - by0
        out = {}
        for rn, m in rooms.items():
            cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            d = ''
            for c in cs:
                if cv2.contourArea(c) < 40: continue
                p = cv2.approxPolyDP(c, 1.6, True)[:, 0, :] - [bx0, by0]
                d += 'M' + 'L'.join(f'{x} {y}' for x, y in p) + 'Z'
            dt = cv2.distanceTransform(m, cv2.DIST_L2, 3)
            y, x = np.unravel_index(np.argmax(dt), dt.shape)
            out[rn] = {'d': d, 'c': [int(x - bx0), int(y - by0)], 'r': int(dt[y, x])}
            kind = fl['rooms'][rn].get('kind', fl.get('kind'))
            if kind: out[rn]['k'] = kind
        png = np.zeros((by1 - by0, bx1 - bx0, 4), np.uint8)
        png[..., 3] = ink[by0:by1, bx0:bx1] * 255
        png[..., 3] = cv2.GaussianBlur(png[..., 3], (3, 3), 0)
        OUT.mkdir(parents=True, exist_ok=True)
        fn = f'{name}-{fl["id"]}.png'
        cv2.imwrite(str(OUT / fn), png, [cv2.IMWRITE_PNG_COMPRESSION, 9])
        floors.append({'id': fl['id'], 'name': fl['name'], 'img': f'data/maps/{fn}',
                       'w': int(bx1 - bx0), 'h': int(by1 - by0), 'ox': int(bx0), 'oy': int(by0), 'rooms': out})
        print(f'{name} {fl["id"]}: {len(out)} rooms')
        if debug:
            vis = np.full((by1 - by0, bx1 - bx0, 3), 255, np.uint8)
            vis[png[..., 3] > 128] = 0
            for rn, r in out.items():
                cv2.putText(vis, rn, (r['c'][0] - 14, r['c'][1] + 4), 0, .33, (200, 0, 0), 1)
            cv2.imwrite(os.path.join(os.environ.get('DEBUG_DIR', '.'), f'{name}-{fl["id"]}-debug.png'), vis)
    return {'id': conf['building'], 'title': conf['title'], 'floors': floors}


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if not a.startswith('-')]
    names = args or sorted(p.stem for p in SRC.glob('*.json'))
    mp = OUT.parent / 'maps.json'
    data = json.loads(mp.read_text()) if mp.exists() else {'buildings': []}
    have = {b['id']: b for b in data['buildings']}
    for n in names:
        b = build(n, '--debug' in sys.argv)
        have[b['id']] = b
    data['buildings'] = sorted(have.values(), key=lambda b: b['id'])
    mp.write_text(json.dumps(data, separators=(',', ':'), ensure_ascii=False))
    print('wrote', mp, os.path.getsize(mp) // 1024, 'KB')
