"""The jack-o'-lantern on a spring, as clean shapes in metres: standing on the ground, front to +Z.

Every `Patch` is one island of the texture. Its UV is in metres too, so a picture is never stretched on it.
The outlines of pumpkin, ears, stem, leaf and face were read off the front picture (see `px`).
"""
from dataclasses import dataclass, field
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial import Delaunay

BONES = ['Box', 'Lid', 'Crank', 'Sway', 'Pumpkin', 'Stem', 'Leaf', 'Left ear', 'Right ear']
PARENT = [-1, 0, 0, 0, 3, 4, 4, 4, 4]

# ---------- sizes ----------
HALF, TOP = .150, .268               # the wooden box, without its brass
WALL, FLOOR = .0265, .012            # from outside to the cloth, and the top of the cloth on the floor
LID_HALF, LID_WIDE, LID_LOW, LID_HIGH = .1555, .1595, .272, .302   # LID_WIDE is half its width, from side to side
HINGE = np.array([0, .2735, -.1535]) # the lid turns about this line
OPEN = 139.                          # degrees, in the resting pose
FOOT, TURNS, PITCH, COIL, WIRE = .0205, 10, .0442, .0515, .0085
NECK = FOOT + TURNS * PITCH          # where the coil meets the pumpkin
PLATE = np.array([HALF, .153, .020]) # middle of the crank
A, B, MID = .1495, .1095, .5625      # the pumpkin: half its width, half its height, its middle
GROOVES = np.radians([26, 54, 80, 108, 132, 158])
THICK, SHELL = .021, .026            # the pumpkin's wall, and how deep the glow is


@dataclass
class Patch:
    name: str
    P: np.ndarray
    UV: np.ndarray
    F: np.ndarray
    bone: str
    mat: str
    dens: float = 1.                 # texture pixels per metre, against the others
    key: str = ''                    # patches with the same key share one place in the texture
    group: str = ''                  # soft edges between patches of one group
    aux: np.ndarray = None           # what the painter wants to know: a place in a picture, or along a part
    W: np.ndarray = None             # weights, when it follows more than one bone
    N: np.ndarray = None
    info: dict = field(default_factory=dict)


def grid(P, closed=False, flip=False):
    """Triangles of a grid of points, [rows, columns, 3]."""
    r, c = P.shape[:2]
    i = np.arange(r * c).reshape(r, c)
    a, b, d, e = i[:-1, :-1], i[:-1, 1:], i[1:, 1:], i[1:, :-1]
    F = np.concatenate([np.stack([a, b, d], -1).reshape(-1, 3), np.stack([a, d, e], -1).reshape(-1, 3)])
    return F[:, ::-1] if flip else F


def cross2(a, b):
    return a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]


def along(P):
    return np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])


def turn(axis, deg):
    a = np.radians(deg); x, y, z = axis; c, s = np.cos(a), np.sin(a)
    return np.array([[c + x*x*(1-c), x*y*(1-c) - z*s, x*z*(1-c) + y*s], [y*x*(1-c) + z*s, c + y*y*(1-c), y*z*(1-c) - x*s], [z*x*(1-c) - y*s, z*y*(1-c) + x*s, c + z*z*(1-c)]])


def spline(P, n, closed=False, even=True):
    """A smooth line through some points."""
    from scipy.interpolate import CubicSpline, PchipInterpolator
    P = np.asarray(P, float)
    if closed: P = np.vstack([P, P[:1]])
    t = along(P) ** .999 if even else np.arange(len(P))
    f = CubicSpline(t, P, bc_type='periodic' if closed else 'natural')
    s = np.linspace(0, t[-1], n + 1 if closed else n)
    return f(s)[:-1] if closed else f(s)


# ---------- from the front picture (1932 wide) to metres ----------
KX, KY = 2 * A / 1525, .2222 / 1243
SHOULDER, SQUAT = 640, .93           # the concept has ears and stem a little lower than the front picture
def px(x, y):
    y = np.asarray(y, float); y = np.where(y < SHOULDER, SHOULDER + (y - SHOULDER) * SQUAT, y)
    return np.stack([(np.asarray(x, float) - 962.5) * KX, .4535 + (1790 - y) * KY], -1)
def to_px(x, y):
    y = 1790 - (y - .4535) / KY
    return x / KX + 962.5, np.where(y < SHOULDER, SHOULDER + (y - SHOULDER) / SQUAT, y)


# ---------- pumpkin ----------
FACE = px(0, 1190)[1]
def profile(s):
    """Half the width at s. The lower half is a little fuller."""
    return A * np.clip(np.sin(s), 0, 1) ** np.where(s < np.pi / 2, .84, .92)


def narrow(s):
    """The middle rib gets narrower towards the stem: the angle of its grooves."""
    t = np.clip((np.asarray(s) / np.pi - .52) / .22, 0, 1); return GROOVES[0] - np.radians(6.5) * t * t * (3 - 2 * t)
def straight(phi, s):
    """The same place on a pumpkin whose grooves all run straight up, and back again with `bend`."""
    a = np.abs(phi); g = narrow(s); return np.sign(phi) * np.where(a < g, a * GROOVES[0] / g, np.where(a < GROOVES[1], GROOVES[0] + (a - g) * (GROOVES[1] - GROOVES[0]) / (GROOVES[1] - g), a))
def bend(phi, s):
    a = np.abs(phi); g = narrow(s); return np.sign(phi) * np.where(a < GROOVES[0], a * g / GROOVES[0], np.where(a < GROOVES[1], g + (a - GROOVES[0]) * (GROOVES[1] - g) / (GROOVES[1] - GROOVES[0]), a))


def rib(phi, s):
    """Where in its rib: -1 and 1 in the grooves, 0 in the middle. And how wide that rib is."""
    g = np.concatenate([-GROOVES[::-1], GROOVES, [2*np.pi - GROOVES[-1]]]); g = np.concatenate([[GROOVES[-1] - 2*np.pi], g])
    p = straight((np.asarray(phi) + np.pi) % (2*np.pi) - np.pi, s)
    i = np.clip(np.searchsorted(g, p, 'right') - 1, 0, len(g) - 2)
    return 2 * (p - g[i]) / (g[i+1] - g[i]) - 1, g[i+1] - g[i]


def skin(phi, s, inward=0., ribs=1.):
    """A point of the pumpkin's skin. phi goes round from the front, s from 0 (underside) to pi (top)."""
    phi, s = np.broadcast_arrays(np.asarray(phi, float), np.asarray(s, float))
    rho = profile(s)
    y = MID - B * np.cos(s)
    nr, ny = np.sin(s) / A, -np.cos(s) / B
    l = np.hypot(nr, ny); nr, ny = nr / l, ny / l
    t, wide = rib(phi, s)
    deep = ribs * .0165 * np.sqrt(wide / np.radians(52)) * np.abs(t) ** 2.6 * np.clip(np.sin(s) * 2.2, 0, 1) ** 1.3
    # Between eyes and mouth the face is smoother.
    ad = np.abs((phi + np.pi) % (2*np.pi) - np.pi); deep = deep * (1 - .8 * np.exp(-((ad - GROOVES[0]) / .16) ** 2) * np.exp(-((y - FACE) / .026) ** 2))
    rho = rho - (deep + inward) * nr
    y = y - (deep + inward) * ny
    y = y - (.020 * np.exp(-(rho / .042) ** 2) * (s > np.pi/2) - .013 * np.exp(-(rho / .036) ** 2) * (s < np.pi/2))
    return np.stack([rho * np.sin(phi), y, rho * np.cos(phi)], -1)


def skin_normal(phi, s):
    phi, s = np.broadcast_arrays(phi, s)
    e = 1e-4
    d1, d2 = skin(phi + e, s) - skin(phi - e, s), skin(phi, s + e) - skin(phi, s - e)
    n = np.cross(d1, d2); l = np.linalg.norm(n, axis=-1, keepdims=True)
    return np.where(l > 1e-12, n / np.maximum(l, 1e-12), np.stack([0*s, np.where(s > 1, 1., -1.), 0*s], -1))


def on_front(xy):
    """Finds phi and s of points seen from the front."""
    out = []
    for x, y in np.atleast_2d(xy):
        r = least_squares(lambda q: (skin(q[0], q[1])[:2] - (x, y)) * 1e3, [np.arcsin(np.clip(x / A, -.9, .9)), np.arccos(np.clip((MID - y) / B, -.95, .95))], x_scale=.1)
        out.append(r.x)
    return np.array(out)


def bow(a, b, out, n):
    """From a to b with a belly to the right of the way, without b itself."""
    a, b = np.array(a, float), np.array(b, float); d = b - a; m = (a + b) / 2 + out * np.array([-d[1], d[0]])
    t = np.linspace(0, 1, n, endpoint=False)[:, None]
    return (1-t)**2 * a + 2*t*(1-t) * (2*m - (a+b)/2) + t**2 * b


def holes():
    """The carved face, as closed lines in the front picture, all in the same direction."""
    eye = np.vstack([bow((662, 805), (482, 1085), .085, 5), bow((482, 1085), (494, 1099), .1, 1), bow((494, 1099), (800, 1117), -.008, 4), bow((800, 1117), (809, 1105), .1, 1), bow((809, 1105), (669, 806), .09, 5)])
    nose = np.vstack([bow((890, 1084), (884, 1098), .15, 1), bow((884, 1098), (958, 1217), .06, 2), bow((958, 1217), (972, 1217), .2, 1), bow((972, 1217), (1046, 1098), .06, 2), bow((1046, 1098), (1040, 1084), .15, 1), bow((1040, 1084), (890, 1084), .02, 2)])
    low = spline([(485, 1192), (560, 1345), (690, 1470), (820, 1530), (963, 1548), (1106, 1530), (1236, 1470), (1366, 1345), (1441, 1192)], 19)
    up = spline([(1441, 1192), (1340, 1255), (1200, 1298), (963, 1320), (726, 1298), (586, 1255), (485, 1192)], 15)
    other = eye.copy(); other[:, 0] = 1926 - other[:, 0]
    return {'eye right': eye, 'eye left': other[::-1], 'nose': nose, 'mouth': np.vstack([low[:-1], up[:-1]])}


def inside(P, loop):
    x, y = P[:, 0], P[:, 1]; a, b = loop, np.roll(loop, -1, 0); r = np.zeros(len(P), bool)
    for (x0, y0), (x1, y1) in zip(a, b):
        if y0 != y1: r ^= ((y0 > y) != (y1 > y)) & (x < (x1 - x0) * (y - y0) / (y1 - y0) + x0)
    return r


CENTRE = np.array([0, MID, 0])
def cut_way(P):
    d = P - CENTRE; d = d / np.linalg.norm(d, axis=-1, keepdims=True) * .8 + [0, 0, .2]
    return d / np.linalg.norm(d, axis=-1, keepdims=True)


def pumpkin():
    out = []
    rows = np.pi * np.array([.035, .07, .105, *np.linspace(.145, .875, 20), .91, .94, .97])
    s_fine = np.linspace(0, np.pi, 400)
    arc = along(np.stack([profile(s_fine), B * np.cos(s_fine)], 1))
    flat = lambda ph, s: np.stack([ph * profile(s), np.interp(s, s_fine, arc)], -1)
    G = np.concatenate([-GROOVES[::-1], GROOVES, [2*np.pi - GROOVES[-1]]])
    loops = {n: on_front(px(h[:, 0], h[:, 1])) for n, h in holes().items()}
    charts = [('front', -GROOVES[1], GROOVES[1]), ('side left', GROOVES[1], GROOVES[4]), ('back', GROOVES[4], 2*np.pi - GROOVES[4]), ('side right', -GROOVES[4], -GROOVES[1])]
    for name, lo, hi in charts:
        mid = (lo + hi) / 2
        cuts = [g for g in np.concatenate([G, G + 2*np.pi]) if lo - 1e-6 <= g <= hi + 1e-6]
        pts = []
        for k, s in enumerate(rows):
            far = np.sin(s)
            for a, b in zip(cuts[:-1], cuts[1:]):
                n = max(2, 2 * round((b - a) / np.radians(9.5) / 2))
                n = n if far > .5 else max(2, 2 * round(n / 4))
                u = np.linspace(-1, 1, n + 1)[:-1]; u = np.sign(u) * np.abs(u) ** .8
                pts += [(a + (x + 1) / 2 * (b - a), s) for x in u]
            pts.append((cuts[-1], s))
            if 2 < k < len(rows) - 2: pts += [(g, (s + rows[k+1]) / 2) for g in cuts]      # the grooves are edges of the mesh, so they stay sharp
        if name == 'front':
            pts += [(0, 0), (0, np.pi)]
        else:
            pts += [(mid, 0), (mid, np.pi)]
        q = np.array(pts)
        if name == 'front': q[:, 0] = bend(q[:, 0], q[:, 1])
        uv = flat(q[:, 0] - mid, q[:, 1])
        edge = []
        if name == 'front':
            for n, l in loops.items():
                f = flat(l[:, 0], l[:, 1]); near = np.min(np.linalg.norm(uv[:, None] - f[None], axis=2), 1)
                # A point within the circle on a cut edge would take that edge out of the triangulation.
                half = (np.roll(f, -1, 0) - f) / 2; free = (np.linalg.norm(uv[:, None] - (f + half)[None], axis=2) > np.linalg.norm(half, axis=1) * 1.05).all(1)
                keep = ~inside(uv, f) & (near > .0045) & free; q, uv = q[keep], uv[keep]
            for n, l in loops.items():
                edge.append((len(q), len(l))); q = np.vstack([q, l]); uv = np.vstack([uv, flat(l[:, 0], l[:, 1])])
        F = Delaunay(uv).simplices
        m = uv[F].mean(1)
        ok = np.ones(len(F), bool)
        if name == 'front':
            for n, l in loops.items(): ok &= ~inside(m, flat(l[:, 0], l[:, 1]))
        area = cross2(uv[F[:, 1]] - uv[F[:, 0]], uv[F[:, 2]] - uv[F[:, 0]])
        F = np.where((area < 0)[:, None], F[:, ::-1], F)
        # Slivers along the outline of the chart.
        F = F[ok & (np.abs(area) > 2e-7)]
        for start, n in edge:   # every cut edge has to be an edge of the skin, or there is a gap
            have = {tuple(sorted(e)) for f in F for e in ((f[0], f[1]), (f[1], f[2]), (f[2], f[0]))}
            for k in range(n): assert tuple(sorted((start + k, start + (k + 1) % n))) in have, 'the cut is not closed'
        P = skin(q[:, 0], q[:, 1])
        out.append(Patch('pumpkin ' + name, P, uv, F, 'Pumpkin', 'pumpkin', 1.45 if name == 'front' else 1., N=skin_normal(q[:, 0], q[:, 1]), aux=np.column_stack([q, P[:, :2]])))
    for n, l in loops.items():
        a = skin(l[:, 0], l[:, 1]); b = a - cut_way(a) * THICK
        if n == 'mouth': b[:, 1] = np.clip(b[:, 1], None, a[:, 1] + .008)
        a, b = [np.vstack([v, v[:1]]) for v in (a, b)]
        u = along(a); P = np.stack([a, b]); m = len(a)
        UV = np.stack([np.stack([u, 0*u], 1), np.stack([u, 0*u - THICK], 1)])
        aux = np.zeros((2, m, 4)); aux[1, :, 0] = 1; aux[:, :, 1] = a[:, 1]; aux[:, :, 2] = a[:, 0]; aux[:, :, 3] = u / u[-1]
        # The loops run one way round, so the walls face into the hole.
        c = (a[:-1].mean(0)); d1 = np.cross(P[0, 1] - P[0, 0], P[1, 0] - P[0, 0]); flip = d1 @ (c - P[0, 0]) < 0
        out.append(Patch('cut ' + n, P.reshape(-1, 3), UV.reshape(-1, 2), grid(P, flip=flip), 'Pumpkin', 'cut', 1.1, group='cut ' + n, aux=aux.reshape(-1, 4)))
    ph, s = np.meshgrid(np.radians(np.linspace(-50, 50, 9)), np.pi * np.linspace(.18, .78, 9))
    P = skin(ph, s, inward=SHELL, ribs=.35)
    out.append(Patch('glow', P.reshape(-1, 3), P.reshape(-1, 3)[:, :2], grid(P), 'Pumpkin', 'glow', 1., aux=P.reshape(-1, 3)))
    for side in (-1, 1):
        h = np.array([(655, 1278), (662, 1330), (682, 1378), (706, 1414), (726, 1431), (741, 1413), (760, 1372), (790, 1302)], float)
        if side > 0: h[:, 0] = 1926 - h[:, 0]
        xy = px(h[:, 0], h[:, 1]); q = on_front(xy); S = skin(q[:, 0], q[:, 1]); w = cut_way(S)
        rim, back = S - w * .0075, S - w * .0165
        ridge = np.stack([(rim[0] + rim[7]) / 2, (rim[2] + rim[5]) / 2]) + [0, 0, .0035]
        P = np.vstack([rim, ridge, back]); n = len(rim)
        F = [(0, 1, 8), (1, 2, 8), (2, 9, 8), (2, 3, 9), (3, 4, 9), (4, 5, 9), (5, 8, 9), (5, 6, 8), (6, 7, 8)]
        for k in range(n - 1): F += [(k, 10 + k, 10 + k + 1), (k, 10 + k + 1, k + 1)]
        F = np.array(F); F = F if side < 0 else F[:, ::-1]
        UV = P[:, :2] * [-side, 1]; UV[10:] += (UV[10:] - UV[:8].mean(0)) * .55
        out.append(Patch(f'fang {side}', P, UV, F, 'Pumpkin', 'fang', 1., key='fang', group=f'fang {side}', aux=P.copy()))
    return out


def ears():
    out = []
    for side, bone in ((-1, 'Right ear'), (1, 'Left ear')):
        outer = spline([(372, 950), (303, 862), (287, 740), (300, 620), (335, 500), (372, 430)], 8)
        inner = spline([(765, 655), (692, 590), (612, 520), (534, 469), (467, 430), (432, 411)], 8)
        t = np.linspace(0, 1, 8)
        rows = []
        for k in range(8):
            o, i = px(*outer[k]), px(*inner[k]); w = np.linalg.norm(i - o); d = (i - o) / w
            a = 1 - t[k]
            z0 = .030 * a + .012                      # the front rim leans back towards the tip
            bulge = .010 + .060 * a ** .8             # how far the back is rounded
            lip = min(.0115, w * .24) if k < 7 else w * .3
            deep = .0165 * np.clip(a * 2.2, 0, 1)
            at = lambda f, z: np.array([*(o + d * w * f), z])
            f = lip / w
            rows.append([at(0, z0 - .006), at(f * .45, z0 + .001), at(f, z0), at(f + .08, z0 - deep), at(.5, z0 - deep * 1.25), at(1 - f - .08, z0 - deep), at(1 - f, z0), at(1 - f * .45, z0 + .001), at(1, z0 - .006),
                         at(.93, z0 - .45 * bulge), at(.72, z0 - .88 * bulge), at(.5, z0 - bulge), at(.28, z0 - .88 * bulge), at(.07, z0 - .45 * bulge), at(0, z0 - .006)])
        P = np.array(rows)
        if side > 0: P[..., 0] *= -1
        tip = P[-1, :-1].mean(0); tip[1] = px(0, 405)[1]; tip[2] = P[-1, :9, 2].mean() - .004
        P = np.concatenate([P, np.broadcast_to(tip, (1, 15, 3))])
        for n, c0, c1 in (('front', 0, 9), ('back', 8, 15)):
            Q = P[:, c0:c1]; m = Q.shape[1]
            across = np.array([along(r) - along(r)[-1] / 2 for r in Q])
            up = along(Q[:, m // 2]); UV = np.stack([across * (1 if side < 0 else -1), np.broadcast_to(up[:, None], across.shape)], -1)
            F = grid(Q, flip=side > 0); F = F[np.array([np.linalg.norm(np.cross(Q.reshape(-1, 3)[f[1]] - Q.reshape(-1, 3)[f[0]], Q.reshape(-1, 3)[f[2]] - Q.reshape(-1, 3)[f[0]])) > 1e-9 for f in F])]
            aux = np.column_stack([Q.reshape(-1, 3), np.broadcast_to(np.arange(m), Q.shape[:2]).reshape(-1)])
            low = px(0, SHOULDER)[1]; Q = Q * [1, .83, 1] + [0, low * .17, -.034]   # where the concept has them, seen at an angle
            out.append(Patch(f'{bone} {n}', Q.reshape(-1, 3), UV.reshape(-1, 2), F, bone, 'ear ' + n, 1.15 if n == 'front' else .9, group=bone, aux=aux))
    return out


def sweep(C, radius, sides, shape=None, up=(0, 0, 1)):
    """A tube along a line. `shape(i, angle)` makes it less round."""
    C = np.asarray(C, float); T = np.gradient(C, axis=0); T /= np.linalg.norm(T, axis=1)[:, None]
    n = np.array(up, float); rows = []
    for k in range(len(C)):
        n = n - T[k] * (n @ T[k]); n /= np.linalg.norm(n); b = np.cross(T[k], n)
        a = np.linspace(0, 2*np.pi, sides + 1); r = radius[k] * (shape(k, a) if shape else 1)
        rows.append(C[k] + (r * np.cos(a))[:, None] * n + (r * np.sin(a))[:, None] * b)
    return np.array(rows)


def tube_uv(P, r=None):
    u = np.linspace(0, 1, P.shape[1]); v = along(P[:, 0] * .5 + P[:, P.shape[1] // 2] * .5)
    wide = np.array([along(p)[-1] for p in P]) if r is None else np.full(len(P), r)
    return np.stack([(u[None] - .5) * wide[:, None], np.broadcast_to(v[:, None], P.shape[:2])], -1)


def stem_and_leaf():
    way = np.array([(1003, 640), (1006, 590), (1012, 520), (1040, 430), (1060, 335), (1030, 265), (980, 225), (925, 212), (860, 232), (812, 275), (793, 330), (808, 375), (845, 402), (885, 398), (913, 370), (912, 335)], float)
    fat = np.array([150, 128, 100, 66, 61, 59, 57, 56, 52, 48, 45, 41, 36, 31, 26, 15]) * KX
    from scipy.interpolate import CubicSpline
    t = np.arange(len(way)); s = np.linspace(0, len(way) - 1, 24)
    C2 = CubicSpline(t, px(way[:, 0], way[:, 1]))(s); r = CubicSpline(t, fat)(s)
    z = np.interp(s, [0, 3, 8, 12, 15], [0, 0, .004, .010, .013])
    # Around the curl the line is stretched a little more to the side than up, as the picture is.
    P = sweep(np.column_stack([C2, z]), r, 9, lambda k, a: 1 + (.10 * np.cos(a * 5) + .02) * np.clip(1.2 - k / 5, 0, 1), up=(0, 0, 1))
    tip = P[-1].mean(0) + np.array([*(C2[-1] - C2[-2]), 0]) * .8
    P = np.concatenate([P, np.broadcast_to(tip, (1, P.shape[1], 3))])
    Q = P.reshape(-1, 3); UV = tube_uv(P)
    aux = np.column_stack([Q, np.repeat(np.linspace(0, 1, len(P)), P.shape[1]), np.tile(np.linspace(0, 1, P.shape[1]), len(P))])
    out = [Patch('stem', Q, UV.reshape(-1, 2), facing_out(P, grid(P)), 'Stem', 'stem', 1.1, group='stem', aux=aux)]
    # Leaf: front and back on one outline, bent along its middle line.
    edge = np.array([(1128, 436), (1143, 395), (1143, 350), (1136, 305), (1150, 262), (1180, 222), (1222, 186), (1290, 155), (1365, 141), (1374, 168), (1394, 185), (1478, 200), (1580, 213), (1548, 268), (1505, 320), (1455, 358), (1448, 380), (1452, 412), (1395, 446), (1335, 470), (1268, 472), (1205, 459), (1158, 458)], float)
    rib_ = spline([(1128, 440), (1205, 350), (1300, 278), (1400, 243), (1540, 218)], 7)
    more = np.array([(1215, 260), (1300, 205), (1390, 212), (1250, 410), (1340, 400), (1420, 330), (1470, 250)], float)
    pts = np.vstack([edge, rib_[1:-1], more]); n = len(edge)
    F = Delaunay(pts).simplices; F = F[inside(pts[F].mean(1), edge)]
    ar = cross2(pts[F[:, 1]] - pts[F[:, 0]], pts[F[:, 2]] - pts[F[:, 0]]); F = np.where((ar > 0)[:, None], F[:, ::-1], F)
    xy = px(pts[:, 0], pts[:, 1]); base = px(1128, 440); way_ = px(1540, 218) - base; L = np.linalg.norm(way_); d = way_ / L
    a = (xy - base) @ d / L; c = (xy - base) @ np.array([-d[1], d[0]])
    z = .002 + .016 * np.sin(np.clip(a, 0, 1) * np.pi * .9) + 2.6 * c ** 2 * 3 - .010 * a ** 2
    off = np.where(np.arange(len(pts)) < n, .0012, .0019)
    for face in (1, -1):
        P = np.column_stack([xy, z + face * off])
        out.append(Patch('leaf ' + ('front' if face > 0 else 'back'), P, xy * [face, 1], F if face > 0 else F[:, ::-1], 'Leaf', 'leaf', 1.15 if face > 0 else .9, group='leaf %d' % face, aux=np.column_stack([P, np.full(len(P), face)])))
    ring = np.array([np.column_stack([xy[:n], z[:n] + .0012]), np.column_stack([xy[:n], z[:n] - .0012])]); ring = np.concatenate([ring, ring[:, :1]], 1)
    u = along(ring[0]); UV = np.stack([np.stack([u, 0*u], 1), np.stack([u, 0*u - .0024], 1)])
    out.append(Patch('leaf edge', ring.reshape(-1, 3), UV.reshape(-1, 2), facing(ring, grid(ring), base2=np.array([*xy[:n].mean(0), .01])), 'Leaf', 'leaf edge', .5, group='leaf edge', aux=ring.reshape(-1, 3)))
    w = spline([(1062, 520), (1085, 486), (1108, 458), (1132, 436), (1160, 405), (1195, 364)], 7)
    wxy = px(w[:, 0], w[:, 1]); wz = np.array([.002, .003, .003, .003, .004, .006, .009])
    P = sweep(np.column_stack([wxy, wz]), np.array([26, 22, 18, 16, 12, 8, 3]) * KX, 6)
    out.append(Patch('petiole', P.reshape(-1, 3), tube_uv(P).reshape(-1, 2), facing_out(P, grid(P)), 'Leaf', 'petiole', .9, group='petiole', aux=P.reshape(-1, 3)))
    return out


def facing_out(P, F):
    """Turns a tube's triangles so that they face away from its middle line."""
    Q = P.reshape(-1, 3); c = P[:, :-1].mean(1); row = F // P.shape[1]
    n = np.cross(Q[F[:, 1]] - Q[F[:, 0]], Q[F[:, 2]] - Q[F[:, 0]]); m = Q[F].mean(1) - c[row].mean(1)
    F = F[np.linalg.norm(n, axis=1) > 1e-12]
    return F if (n * m).sum() > 0 else F[:, ::-1]


def facing(P, F, base2):
    Q = P.reshape(-1, 3); n = np.cross(Q[F[:, 1]] - Q[F[:, 0]], Q[F[:, 2]] - Q[F[:, 0]])
    return F if (n * (Q[F].mean(1) - base2)).sum() > 0 else F[:, ::-1]


# ---------- spring ----------
def coil():
    per, m = 20, 8; n = TURNS * per + 1
    t = np.linspace(0, 1, n); a = 2*np.pi * TURNS * t + 5.5
    C = np.column_stack([COIL * np.sin(a), FOOT + (NECK - FOOT) * t, COIL * np.cos(a)])
    end = np.clip((t * TURNS - TURNS + .5) / .5, 0, 1); C[:, 1] += .016 * end ** 2 * (3 - 2 * end)      # its end goes up into the pumpkin
    T = np.column_stack([COIL * np.cos(a) * 2*np.pi*TURNS, np.full(n, NECK - FOOT), -COIL * np.sin(a) * 2*np.pi*TURNS]); T /= np.linalg.norm(T, axis=1)[:, None]
    N = np.column_stack([np.sin(a), 0*a, np.cos(a)]); Bn = np.cross(T, N)
    ph = np.linspace(0, 2*np.pi, m + 1)
    P = C[:, None] + WIRE * (np.cos(ph)[None, :, None] * N[:, None] + np.sin(ph)[None, :, None] * Bn[:, None])
    out = []; step = 2*np.pi / per * np.hypot(COIL, (NECK - FOOT) / TURNS / 2 / np.pi)
    for k in range(TURNS):
        Q = P[k*per:(k+1)*per + 1]; r = Q.shape[0]
        u = np.broadcast_to(np.linspace(0, 2*np.pi * WIRE, m + 1)[None], (r, m + 1)); v = np.broadcast_to(np.arange(r)[:, None] * step, (r, m + 1))
        W = np.zeros((r, m + 1, len(BONES))); w = t[k*per:(k+1)*per + 1]; W[..., 0] = 1 - w[:, None]; W[..., 4] = w[:, None]
        no = (Q - C[k*per:(k+1)*per + 1][:, None]) / WIRE
        out.append(Patch(f'coil {k}', Q.reshape(-1, 3), np.stack([u, v], -1).reshape(-1, 2), facing_out(Q, grid(Q)), 'Box', 'coil', 1.1, key='coil', N=no.reshape(-1, 3), W=W.reshape(-1, len(BONES)),
                         aux=np.column_stack([np.tile(ph, r), np.repeat(np.arange(r) / per, m + 1)]), info={'ring': np.repeat(np.arange(r) + k*per, m + 1)}))
    return out


# ---------- box ----------
SIDES = [('front', 0), ('left', 270), ('back', 180), ('right', 90)]   # the last three share one texture, painted from the plain left side
POST, RAIL = .028, .0235
def box():
    out = []; b = .0045; h = HALF - b
    xs = np.array([-h, -(HALF - POST), -(HALF - POST - .003), 0, HALF - POST - .003, HALF - POST, h])
    ys = np.array([b + .001, RAIL, RAIL + .003, TOP - b])
    for name, deg in SIDES:
        R = turn((0, 1, 0), deg)
        P = np.array([[(x, y, HALF - (.0032 if 1 < i < 5 and j > 1 else 0)) for i, x in enumerate(xs)] for j, y in enumerate(ys)])
        side = np.array([[HALF, y, h] for y in ys])[:, None]                       # round the corner to the next side
        P = np.concatenate([P, side], 1)
        low, high = P[:1].copy(), P[-1:].copy(); low[..., 1], high[..., 1] = .001, TOP; low[..., 2] = high[..., 2] = h
        low[:, -1], high[:, -1] = [h, .001, h], [h, TOP, h]
        P = np.concatenate([low, P, high]); uv = np.stack([P[..., 0], P[..., 1]], -1); uv[:, -1, 0] = h + b * 1.414
        uv[0, :, 1] = ys[0] - b * 1.2; uv[-1, :, 1] = ys[-1] + b * 1.414
        aux = np.column_stack([uv.reshape(-1, 2), P.reshape(-1, 3)[:, 2]])
        out.append(Patch('side ' + name, P.reshape(-1, 3) @ R.T, uv.reshape(-1, 2), grid(P), 'Box', 'plank', 1.35 if name == 'front' else 1., key='' if name == 'front' else 'side', group='wood', aux=aux))
        i = HALF - WALL
        rim = np.array([[(-h, TOP, h), (h, TOP, h)], [(-i, TOP, i), (i, TOP, i)]])
        out.append(Patch('rim ' + name, rim.reshape(-1, 3) @ R.T, rim.reshape(-1, 3)[:, [0, 2]] * [1, -1], grid(rim), 'Box', 'rim', 1., key='rim', group='wood', aux=rim.reshape(-1, 3)))
        wall = np.array([[(-w, y, -w), (0, y, -w - .002 * s), (w, y, -w)] for y, w, s in ((FLOOR, i - .0005, 0), (.09, i + .0005, 1), (.2, i + .0005, 1), (TOP - .007, i - .0018, 0), (TOP - .0015, i - .0008, 0), (TOP, i, 0))])
        v = along(wall[:, 0])
        out.append(Patch('lining ' + name, wall.reshape(-1, 3) @ R.T, np.column_stack([wall.reshape(-1, 3)[:, 0], np.repeat(v, 3)]), grid(wall), 'Box', 'cloth', .55, key='lining', group='lining ' + name, aux=np.column_stack([wall.reshape(-1, 3)[:, :2]])))
    f = HALF - WALL
    P = np.array([(-f, FLOOR, f), (f, FLOOR, f), (f, FLOOR, -f), (-f, FLOOR, -f)]); out.append(Patch('floor', P, P[:, [0, 2]] * [1, -1], np.array([(0, 1, 2), (0, 2, 3)]), 'Box', 'cloth floor', .5, aux=P[:, [0, 2]]))
    P = np.array([(-h, .001, -h), (h, .001, -h), (h, .001, h), (-h, .001, h)]); out.append(Patch('underside', P, P[:, [0, 2]], np.array([(0, 1, 2), (0, 2, 3)]), 'Box', 'under', .3, aux=P[:, [0, 2]]))
    return out + caps() + [star()]


def dome(at, out, r, high, sides=6, name='rivet', bone='Box'):
    """A small round nail head."""
    z = np.array(out, float); x = np.cross([.3, 1, .2], z); x /= np.linalg.norm(x); y = np.cross(z, x)
    a = np.linspace(0, 2*np.pi, sides, endpoint=False); ring = lambda q, h: np.array(at) + q * r * (np.cos(a)[:, None] * x + np.sin(a)[:, None] * y) + z * h
    P = np.vstack([ring(1, -.0005), ring(.72, high * .75), [np.array(at) + z * high]]); F = []
    for k in range(sides): j = (k + 1) % sides; F += [(k, j, sides + j), (k, sides + j, sides + k), (sides + k, sides + j, 2 * sides)]
    flat = np.vstack([np.column_stack([np.cos(a), np.sin(a)]) * r * 1.5, np.column_stack([np.cos(a), np.sin(a)]) * r * .78, [[0, 0]]])
    return Patch(name, P, flat, np.array(F), bone, 'rivet', 1., key='rivet', group=f'{name} {at}', aux=flat / r)


CAP = .0035
def caps():
    """Brass on the eight corners. The ones on top leave the inside of the box free."""
    out = []; b = .0045
    wall = np.array([(b, b), (.049, b), (.049, .016), (.035, .034), (.026, .049), (b, .049)])
    rim = np.array([(b, b), (.049, b), (.0475, .0165), (.0275, .0215), (.0215, .0275), (.0165, .0475), (b, .049)])
    for sx in (-1, 1):
        for sz in (-1, 1):
            for top in (1, 0):
                O = np.array([sx * HALF, TOP if top else .0, sz * HALF]); O[1] += CAP if top else 0
                ax = [np.array([-sx, 0, 0.]), np.array([0, -1. if top else 1., 0]), np.array([0, 0, -sz * 1.])]
                lift = CAP
                out_ = [-ax[0], -ax[1], -ax[2]]
                O = O + np.array([sx * lift, 0, sz * lift])
                # Each face: its two directions, its outline, and which way it looks.
                faces = [(ax[0], ax[1], wall, out_[2]), (ax[2], ax[1], wall, out_[0]), (ax[0], ax[2], rim if top else wall, out_[1])]
                mirror = sx * sz * (1 if top else -1) > 0
                P, UV, F, aux = [], [], [], []; off = [(0, 0), (0, 0), (0, 0)]; n0 = 0
                for (u, v, poly, w), o, way in zip(faces, off, ('front', 'side', 'top')):
                    k = len(poly); p = O + poly[:, :1] * u + poly[:, 1:] * v
                    skirt = poly.copy(); c = poly.mean(0)
                    for q in range(1, k): skirt[q] = poly[q] + (poly[q] - c) / np.linalg.norm(poly[q] - c) * .0022
                    skirt[1, 1] = poly[1, 1]; skirt[k-1, 0] = poly[k-1, 0]
                    low = O + skirt[:, :1] * u + skirt[:, 1:] * v - w * (lift + .0005)
                    P += [*p, *low[1:]]
                    flat = lambda a: a * ([1, -1] if way == 'front' else [-1, -1] if way == 'side' else [1, 1]) + o
                    out2 = poly[1:] + (poly[1:] - c) / np.linalg.norm(poly[1:] - c, axis=1)[:, None] * .004
                    out2[0, 1], out2[-1, 0] = poly[1, 1], poly[k-1, 0]        # not into the strip beside it
                    UV += [*flat(poly), *flat(out2)]
                    aux += [(*q, 0) for q in poly] + [(*q, 1) for q in skirt[1:]]
                    f = [(n0, n0 + q, n0 + q + 1) for q in range(1, k - 1)]
                    f += [t for q in range(1, k - 1) for t in ((n0 + q, n0 + k + q - 1, n0 + k + q), (n0 + q, n0 + k + q, n0 + q + 1))]
                    good = np.cross(P[f[0][1]] - P[f[0][0]], P[f[0][2]] - P[f[0][0]]) @ w > 0
                    F += f if good else [t[::-1] for t in f]
                    n0 += 2 * k - 1
                P = np.array(P); k0, k1 = 2 * len(wall) - 1, 2 * (2 * len(wall) - 1)
                # Round edges between the three faces.
                def strip(a, b_, c, d, w):
                    f = [(a, b_, c), (a, c, d)]; n = np.cross(P[b_] - P[a], P[c] - P[a]); F.extend(f if n @ w > 0 else [t[::-1] for t in f])
                e = len(wall) - 1; er = len(faces[2][2]) - 1
                strip(0, e, k0 + e, k0, out_[0] + out_[2]); strip(0, 1, k1 + 1, k1, out_[1] + out_[2]); strip(k0, k0 + 1, k1 + er, k1, out_[0] + out_[1])
                t = (0, k0, k1); F.append(t if np.cross(P[k0] - P[0], P[k1] - P[0]) @ (out_[0] + out_[1] + out_[2]) > 0 else t[::-1])
                name = f'cap {sx} {sz} {top}'
                out.append(Patch(name, P, np.array(UV), np.array(F), 'Box', 'brass cap', 1.25, key=f'cap {top}', group=name, aux=np.array(aux), info={'mirror': mirror}))
                for u, w in ((ax[0], out_[2]), (ax[2], out_[0])):
                    out.append(dome(O + u * .0210 + ax[1] * (.0265 if top else .0265), w, .0068, .0042, name='rivet'))
    return out


def star():
    a = np.pi / 2 + np.arange(10) * np.pi / 5; r = np.where(np.arange(10) % 2, .0172, .0345); c = np.array([0, .1475])
    ring = np.column_stack([np.cos(a) * r, np.sin(a) * r]) + c; z = HALF - .0032
    mid = (ring - c) * .93 + c
    P = np.vstack([np.column_stack([ring, np.full(10, z - .001)]), np.column_stack([mid, np.full(10, z + .0045)]), [[*c, z + .0125]]]); F = []
    for k in range(10): j = (k + 1) % 10; F += [(k, j, 10 + j), (k, 10 + j, 10 + k), (10 + k, 10 + j, 20)]
    UV = np.vstack([(ring - c) * 1.12, mid - c, [[0, 0]]])
    return Patch('star', P, UV, np.array(F), 'Box', 'star', 1.3, group='star', aux=np.column_stack([P[:, 0], P[:, 1], P[:, 2]]), info={'facets': True})


# ---------- lid, hinges, crank ----------
def lid():
    """Built closed, then opened."""
    c, k = .022, 4; L = LID_HALF
    def ring(inset, y):
        r = max(c - inset, .001); e = L - inset - r; a = np.linspace(0, np.pi / 2, k)
        return np.array([(sx * e + r * np.cos(q + o), y, sz * e + r * np.sin(q + o)) for (sx, sz), o in (((1, 1), 0), ((-1, 1), np.pi/2), ((-1, -1), np.pi), ((1, -1), 1.5*np.pi)) for q in a])
    out = []; b = .006
    top = np.vstack([ring(b, LID_HIGH), ring(0, LID_HIGH - b)]); n = 4 * k
    F = [(0, q + 1, q) for q in range(1, n - 1)] + [t for q in range(n) for t in ((q, (q+1) % n, n + (q+1) % n), (q, n + (q+1) % n, n + q))]
    uv = top[:, [0, 2]].copy() * [1, -1]; uv[n:] *= (L + b * .4) / L
    out.append(Patch('lid top', top, uv, np.array(F), 'Lid', 'lid top', 1., group='lid', aux=uv.copy()))
    a, d = ring(0, LID_HIGH - b), ring(0, LID_LOW + .004); rim = np.stack([d, a]); rim = np.concatenate([rim, rim[:, :1]], 1)
    u = along(rim[0]); q = len(u) // 2
    # In two halves, so that they fit in the texture.
    UV = np.stack([np.column_stack([u, np.full(len(u), rim[i, 0, 1])]) for i in (0, 1)])
    for h, sl in (('a', slice(0, q + 1)), ('b', slice(q, None))):
        R = rim[:, sl]; out.append(Patch('lid rim ' + h, R.reshape(-1, 3), UV[:, sl].reshape(-1, 2), facing(R, grid(R), np.array([0, .287, 0])), 'Lid', 'lid rim', 1., key='', group='lid', aux=np.column_stack([UV[:, sl].reshape(-1, 2), R.reshape(-1, 3)])))
    f = .030; i = L - f; o = ring(.004, LID_LOW); e = ring(0, LID_LOW + .004)
    inner = np.array([(i, LID_LOW, i), (-i, LID_LOW, i), (-i, LID_LOW, -i), (i, LID_LOW, -i)]); P = np.vstack([e, o, inner]); F = []
    for q in range(n):
        j = (q + 1) % n; F += [(q, j, n + j), (q, n + j, n + q)]
        g, g2 = q // k, j // k; F.append((n + q, n + j, 2*n + g))
        if g != g2: F.append((n + j, 2*n + g2, 2*n + g))
    F = np.array(F); nn = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]); F = np.where((nn[:, 1] > 0)[:, None], F[:, ::-1], F)
    uv = P[:, [0, 2]].copy(); uv[:n] *= (L + .002) / L
    well = .0115
    w = np.array([[(x, LID_LOW + well, z) for x in np.linspace(-i, i, 5)] for z in np.linspace(-i, i, 5)]); puff = np.outer(*[np.array([0, .75, 1, .75, 0])] * 2)
    w[..., 1] -= .0055 * puff
    edge = np.vstack([inner, inner[:1]]); up = edge + [0, well, 0]; wallp = np.stack([edge, up])
    # Frame, its inner walls and the cloth lie in one island, one inside the other.
    start = len(P); cloth = w.reshape(-1, 3); shrink = (i - .0075) / i
    P2 = [P, wallp[:, :, :].reshape(-1, 3), cloth]; UV2 = [uv, np.vstack([edge[:, [0, 2]], edge[:, [0, 2]] * shrink]), cloth[:, [0, 2]] * shrink]
    Fw = grid(wallp); m = wallp.reshape(-1, 3); nn = np.cross(m[Fw[:, 1]] - m[Fw[:, 0]], m[Fw[:, 2]] - m[Fw[:, 0]]); Fw = np.where(((nn * ([0, LID_LOW, 0] - m[Fw].mean(1))).sum(1) < 0)[:, None], Fw[:, ::-1], Fw)
    Fc = grid(w); nn = np.cross(cloth[Fc[:, 1]] - cloth[Fc[:, 0]], cloth[Fc[:, 2]] - cloth[Fc[:, 0]]); Fc = np.where((nn[:, 1] > 0)[:, None], Fc[:, ::-1], Fc)
    for nm, P_, U_, F_, gr in (('lid frame', P, UV2[0], F, 'lid'), ('lid well', P2[1], UV2[1], Fw, 'lid well'), ('lid cloth', P2[2], UV2[2], Fc, 'lid cloth')):
        out.append(Patch(nm, P_, U_, F_, 'Lid', 'lid inside', 1.05, key='lid inside', group=gr, aux=U_.copy(), info={'joined': True}))
    R = turn((1, 0, 0), -OPEN)
    for p in out: p.P = (p.P * [LID_WIDE / L, 1, 1] - HINGE) @ R.T + HINGE
    return out


def cylinder(a, b, r, sides, bone, name, mat='brass', key='', caps_=(True, True), dens=.9):
    a, b = np.array(a, float), np.array(b, float); rows = [a, a, b, b]; fat = np.array([r * .86, r, r, r * .86]); d = (b - a) / np.linalg.norm(b - a); e = r * .14
    C = np.array([a, a + d * e, b - d * e, b]); P = sweep(np.array([a, a + d * .25 * np.linalg.norm(b - a), a + d * .75 * np.linalg.norm(b - a), b]), np.full(4, r), sides, up=(0, .3, 1) if abs(d[0]) > .5 else (1, 0, 0))
    for k in range(4): P[k] = C[k] + (P[k] - P[k][:-1].mean(0)) * fat[k] / r
    F = facing_out(P, grid(P)); UV = tube_uv(P); Q = P.reshape(-1, 3); UV = UV.reshape(-1, 2); n = P.shape[1]
    for end, on in ((0, caps_[0]), (3, caps_[1])):
        if not on: continue
        s = len(Q); Q = np.vstack([Q, P[end, :-1]]); an = np.linspace(0, 2*np.pi, n - 1, endpoint=False); L = np.linalg.norm(b - a)
        UV = np.vstack([UV, np.column_stack([np.cos(an), np.sin(an)]) * r * .86 + [0, -r * 1.1 if end == 0 else L + r * 1.1]])
        f = [(s, s + q, s + q + 1) for q in range(1, n - 2)]; w = -d if end == 0 else d
        F = np.vstack([F, f if np.cross(Q[f[0][1]] - Q[f[0][0]], Q[f[0][2]] - Q[f[0][0]]) @ w > 0 else [t[::-1] for t in f]])
    return Patch(name, Q, UV, F, bone, mat, dens, key=key, group=name, aux=np.column_stack([UV, Q]))


def hinges():
    out = []
    for k, x in enumerate((-.098, .098)):
        for q, (lo, hi, bone) in enumerate(((-.023, -.0125, 'Box'), (-.0115, .0115, 'Lid'), (.0125, .023, 'Box'))):
            out.append(cylinder(HINGE + [x + lo, 0, 0], HINGE + [x + hi, 0, 0], .0068, 8, bone, f'hinge {k}{q}', key='hinge mid' if q == 1 else 'hinge end'))
        # A plate on the rim of the box that carries the two outer knuckles.
        P = np.array([(x - .023, TOP + .0009, -.1455), (x + .023, TOP + .0009, -.1455), (x + .023, TOP + .0009, -.1300), (x - .023, TOP + .0009, -.1300)])
        out.append(Patch(f'hinge plate {k}', P, P[:, [0, 2]] * [1, -1], np.array([(0, 2, 1), (0, 3, 2)]), 'Box', 'brass', .9, key='hinge plate', group=f'hinge plate {k}', aux=np.column_stack([P[:, [0, 2]] * [1, -1], P])))
    # Closes the slit between the box and the open lid.
    h = HALF - .0045; P = np.array([(-h, TOP, -h), (h, TOP, -h), (h, HINGE[1] - .0045, HINGE[2] - .0005), (-h, HINGE[1] - .0045, HINGE[2] - .0005)])
    out.append(Patch('hinge strip', P, np.array([(-h, 0), (h, 0), (h, .0085), (-h, .0085)]), np.array([(0, 1, 2), (0, 2, 3)]), 'Box', 'rim', .9, aux=np.column_stack([P[:, 0], P[:, 1], [.1235, .1235, .132, .132]])))
    return out


def crank():
    out = []; c = PLATE - [.0032, 0, 0]; n = 20; a = np.linspace(0, 2*np.pi, n, endpoint=False)
    ring = lambda r, x: np.column_stack([np.full(n, c[0] + x), c[1] + r * np.sin(a), c[2] - r * np.cos(a)])
    rows = [(.0465, 0), (.0465, .0062), (.0440, .0092), (.0160, .0092)]
    P = np.vstack([ring(*r) for r in rows]); F = [t for k in range(3) for q in range(n) for t in ((k*n + q, k*n + (q+1) % n, (k+1)*n + (q+1) % n), (k*n + q, (k+1)*n + (q+1) % n, (k+1)*n + q))]
    F = np.array(F); nn = np.cross(P[F[:, 1]] - P[F[:, 0]], P[F[:, 2]] - P[F[:, 0]]); m = (nn * (P[F].mean(1) - (c - [.02, 0, 0]))).sum(1); F = np.where((m < 0)[:, None], F[:, ::-1], F)
    flat = np.vstack([np.column_stack([np.cos(a), np.sin(a)]) * r for r in (.0535, .0475, .0440, .0160)])
    out.append(Patch('crank plate', P, flat, F, 'Box', 'brass plate', 1., group='crank plate', aux=flat.copy()))
    for q in (90, 210, 330): out.append(dome(c + [.0090, .033 * np.sin(np.radians(q)), -.033 * np.cos(np.radians(q))], (1, 0, 0), .0052, .0034))
    x0 = c[0] + .0085
    out.append(cylinder((x0, *c[1:]), (x0 + .0165, *c[1:]), .0155, 12, 'Crank', 'crank collar', caps_=(False, True)))
    w = np.array([(.0235, 0), (.040, 0), (.052, .0004), (.0585, .004), (.0610, .0105), (.0625, .020), (.0665, .0265), (.0735, .0295), (.088, .030)])
    P = sweep(np.column_stack([x0 - .0015 + w[:, 0] * .96, c[1] + w[:, 1], np.full(len(w), c[2])]), np.full(len(w), .0082), 8)
    out.append(Patch('crank arm', P.reshape(-1, 3), tube_uv(P, .0515).reshape(-1, 2), facing_out(P, grid(P)), 'Crank', 'brass', .9, group='crank arm', aux=np.column_stack([tube_uv(P, .0515).reshape(-1, 2), P.reshape(-1, 3)])))
    k = np.array([x0 + .0035 + .100, c[1] + .030, c[2]]); r = .0325; u, v = np.meshgrid(np.linspace(0, 2*np.pi, 13), np.linspace(-np.pi/2, np.pi/2, 9))
    P = k + r * np.stack([np.sin(v), np.cos(v) * np.sin(u), np.cos(v) * np.cos(u)], -1); UV = np.stack([(u - np.pi) * r * np.maximum(np.cos(v), .0), v * r], -1)
    out.append(Patch('knob', P.reshape(-1, 3), UV.reshape(-1, 2), facing_out(P, grid(P)), 'Crank', 'knob', .95, group='knob', aux=P.reshape(-1, 3) - k, N=((P - k) / r).reshape(-1, 3)))
    return out


# The pumpkin turns about a place 1 mm behind the end of Sway: Blender joins bones that meet exactly when it reads
# an FBX, and a joined bone cannot move.
PIVOT = {'Box': (0, 0, 0), 'Lid': HINGE, 'Crank': PLATE, 'Sway': (0, FOOT, 0), 'Pumpkin': (0, NECK, -.001), 'Stem': (px(1003, 610)[0], px(0, 610)[1], 0), 'Leaf': (*px(1085, 486), .003), 'Left ear': (.088, px(0, 720)[1], -.022), 'Right ear': (-.088, px(0, 720)[1], -.022)}


def normals(patches):
    """Soft normals inside each group. Large faces count more, so that small bevels look round."""
    for g in {p.group for p in patches if p.N is None}:
        mine = [p for p in patches if p.group == g and p.N is None] if g else []
        for some in ([mine] if g else [[p] for p in patches if p.group == '' and p.N is None]):
            P = np.vstack([p.P for p in some]); ids = np.unique(np.round(P * 2e4).astype(int), axis=0, return_inverse=True)[1].ravel(); S = np.zeros((ids.max() + 1, 3)); o = 0
            for p in some:
                n = np.cross(p.P[p.F[:, 1]] - p.P[p.F[:, 0]], p.P[p.F[:, 2]] - p.P[p.F[:, 0]])
                n = n * np.sqrt(np.linalg.norm(n, axis=1))[:, None]
                for c in range(3): np.add.at(S, ids[o + p.F[:, c]], n)
                o += len(p.P)
            S /= np.maximum(np.linalg.norm(S, axis=1), 1e-20)[:, None]; o = 0
            for p in some: p.N = S[ids[o:o + len(p.P)]]; o += len(p.P)


def facets(p):
    """Every triangle on its own, for the cut star."""
    f = p.F.ravel(); p.P, p.UV, p.aux = p.P[f], p.UV[f], p.aux[f]; p.F = np.arange(len(f)).reshape(-1, 3)
    n = np.cross(p.P[1::3] - p.P[::3], p.P[2::3] - p.P[::3]); p.N = np.repeat(n / np.linalg.norm(n, axis=1)[:, None], 3, 0)


def everything():
    parts = pumpkin() + ears() + stem_and_leaf() + coil() + box() + lid() + hinges() + crank()
    for p in parts:
        if p.info.get('facets'): facets(p)
    normals(parts)
    for p in parts:
        if p.W is None: p.W = np.zeros((len(p.P), len(BONES))); p.W[:, BONES.index(p.bone)] = 1
    return parts


if __name__ == '__main__':
    parts = everything(); from collections import Counter
    c = Counter()
    for p in parts: c[p.name.split()[0]] += len(p.F)
    print(c, sum(c.values()), 'triangles'); V = np.vstack([p.P for p in parts]); print(V.min(0), V.max(0))
