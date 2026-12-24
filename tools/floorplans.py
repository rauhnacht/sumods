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


# ------------------------------------------------------------------ drawing it clean
# The photo only says where things are. What the map draws is rebuilt from that: each room becomes a
# rectangle or a polygon with square corners, edges that nearly line up are snapped onto one line so
# neighbours share a wall, and the building's outline and courtyard are drawn the same way.

def ortho(pts, slack=0.18):
    """Make edges that are nearly horizontal or vertical exactly so."""
    pts = [list(map(float, p)) for p in pts]
    n = len(pts)
    for _ in range(2):
        for i in range(n):
            a, b = pts[i], pts[(i + 1) % n]
            dx, dy = b[0] - a[0], b[1] - a[1]
            if abs(dx) <= abs(dy) * slack:
                a[0] = b[0] = (a[0] + b[0]) / 2
            elif abs(dy) <= abs(dx) * slack:
                a[1] = b[1] = (a[1] + b[1]) / 2
    return pts


def shape_of(mask, eps=4.0, boxy=True):
    cs, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    c = max(cs, key=cv2.contourArea)
    x, y, w, h = cv2.boundingRect(c)
    if boxy and cv2.contourArea(c) > 0.86 * w * h:
        return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    p = cv2.approxPolyDP(c, eps, True)[:, 0, :]
    return ortho(p)


def clusters(values, tol):
    """Map each coordinate to the middle of the run of near-equal coordinates it belongs to."""
    vs = sorted(values)
    out, run = {}, [vs[0]] if vs else []
    for v in vs[1:] + [None]:
        if v is not None and v - run[-1] <= tol:
            run.append(v); continue
        mid = round(sum(run) / len(run))
        for r in run: out[r] = mid
        if v is not None: run = [v]
    return out


def tidy(polys, tol=5):
    xs = clusters([p[0] for poly in polys for p in poly], tol)
    ys = clusters([p[1] for poly in polys for p in poly], tol)
    out = []
    for poly in polys:
        q = []
        for x, y in poly:
            pt = [xs[x], ys[y]]
            if not q or q[-1] != pt: q.append(pt)
        if len(q) > 1 and q[0] == q[-1]: q.pop()
        # drop points in the middle of a straight run
        r = []
        for i, pt in enumerate(q):
            a, b = q[i - 1], q[(i + 1) % len(q)]
            if (a[0] == pt[0] == b[0]) or (a[1] == pt[1] == b[1]): continue
            r.append(pt)
        out.append(r if len(r) >= 3 else q)
    return out


def path(poly, ox=0, oy=0, flip=None):
    pts = [((flip - x) if flip else x) - ox for x, _ in poly], [((flip - y) if flip else y) - oy for _, y in poly]
    return 'M' + 'L'.join(f'{x} {y}' for x, y in zip(*pts)) + 'Z'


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
        # a room drawn as a box or polygon gives way to the rooms traced around a point
        traced = np.zeros((S, S), np.uint8)
        for rn, m in rooms.items():
            if 'at' in fl['rooms'][rn]: traced |= m
        for rn, m in rooms.items():
            if 'at' not in fl['rooms'][rn]:
                cut = m & ~cv2.dilate(traced, np.ones((3, 3), np.uint8))
                if cut.sum() > m.sum() * .4: rooms[rn] = cut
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
        # the building's outline: what the wall drawing encloses, plus every room and the courtyard,
        # with the corridors between them closed up
        body = cv2.dilate(ink * 255, np.ones((5, 5), np.uint8))
        body = cv2.morphologyEx(body, cv2.MORPH_CLOSE, np.ones((25, 25), np.uint8))
        for m in rooms.values(): body |= m
        body[y0:y1, x0:x1] = 255
        body = cv2.morphologyEx(body, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_RECT, (41, 41)))
        cs, _ = cv2.findContours(body, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        shells = []
        for c in cs:
            if cv2.contourArea(c) < 3000: continue
            m = np.zeros((S, S), np.uint8); cv2.drawContours(m, [c], -1, 255, -1); shells.append(m)
        names = list(rooms)
        polys = [shape_of(rooms[rn]) for rn in names]
        outlines = [shape_of(m, eps=5, boxy=False) for m in shells]
        court = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
        polys = tidy(polys + outlines + [court])
        k_ = len(names)
        outlines, court, polys = polys[k_:-1], polys[-1], polys[:k_]
        allp = np.array([p for o in outlines for p in o])
        ox_, oy_ = allp.min(axis=0); ex, ey = allp.max(axis=0)
        pad = 6
        if rot:
            bx0, by0, bx1, by1 = S - ex - pad, S - ey - pad, S - ox_ + pad, S - oy_ + pad
            flip = S
        else:
            bx0, by0, bx1, by1 = ox_ - pad, oy_ - pad, ex + pad, ey + pad
            flip = None
        out = {}
        for rn, poly in zip(names, polys):
            m = np.zeros((S, S), np.uint8); cv2.fillPoly(m, [np.int32(poly)], 255)
            dt = cv2.distanceTransform(m, cv2.DIST_L2, 3)
            y, x = np.unravel_index(np.argmax(dt), dt.shape)
            if rot: x, y = S - x, S - y
            out[rn] = {'d': path(poly, bx0, by0, flip), 'c': [int(x - bx0), int(y - by0)], 'r': int(dt.max())}
            kind = fl['rooms'][rn].get('kind', fl.get('kind'))
            if kind: out[rn]['k'] = kind
        floors.append({'id': fl['id'], 'name': fl['name'], 'w': int(bx1 - bx0), 'h': int(by1 - by0),
                       'outline': ''.join(path(o, bx0, by0, flip) for o in outlines), 'court': path(court, bx0, by0, flip), 'rooms': out})
        print(f'{name} {fl["id"]}: {len(out)} rooms')
        if debug:
            k = 2
            vis = np.full((int(by1 - by0) * k, int(bx1 - bx0) * k, 3), 255, np.uint8)
            def pts(d): return [np.int32([[int(a) * k, int(b) * k] for a, b in (p.split() for p in part.split('L'))]) for part in d.strip('Z').replace('M', '').split('ZM')]
            cv2.fillPoly(vis, pts(floors[-1]['outline']), (238, 241, 245))
            cv2.fillPoly(vis, pts(floors[-1]['court']), (255, 255, 255))
            for r in out.values(): cv2.fillPoly(vis, pts(r['d']), (250, 250, 250))
            for r in out.values(): cv2.polylines(vis, pts(r['d']), True, (40, 40, 40), 3, cv2.LINE_AA)
            cv2.polylines(vis, pts(floors[-1]['court']), True, (40, 40, 40), 4, cv2.LINE_AA)
            cv2.polylines(vis, pts(floors[-1]['outline']), True, (20, 20, 20), 7, cv2.LINE_AA)
            for rn, r in out.items():
                cv2.putText(vis, rn, (r['c'][0] * k - 22, r['c'][1] * k + 6), 0, .5, (150, 30, 0), 1, cv2.LINE_AA)
            cv2.imwrite(os.path.join(os.environ.get('DEBUG_DIR', '.'), f'{name}-{fl["id"]}-vec.png'), vis)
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
