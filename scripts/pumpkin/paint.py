"""Paints the texture set of the pumpkin from the pictures of its parts: colour, glow, relief, roughness and metal.

    python paint.py <folder with the pictures> <out.glb> [--blender <path>]

Every texture pixel knows which part it is on and where (`aux`), so each material is a small function.
"""
import argparse, os, subprocess, tempfile
import numpy as np, cv2
from scipy import ndimage
import shape, glb

SIZE = 2048
a = argparse.ArgumentParser(); a.add_argument('pictures'); a.add_argument('out'); a.add_argument('--blender', default='blender'); a.add_argument('--maps'); arg = a.parse_args()

pic = lambda n: cv2.cvtColor(cv2.imread(next(p for p in (f'{arg.pictures}/{n}.{e}' for e in ('jpg', 'png')) if os.path.exists(p))), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
def sample(im, x, y, full=1932.):
    """Colour at a place, where the picture counts as `full` pixels wide."""
    k = im.shape[1] / full; x, y = np.asarray(x, np.float32) * k - .5, np.asarray(y, np.float32) * k - .5; out = np.empty((len(x), 3), np.float32)
    for i in range(0, len(x), 30000): out[i:i+30000] = cv2.remap(im, x[i:i+30000, None].astype(np.float32), y[i:i+30000, None].astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[:, 0]
    return out
mix = lambda a, b, t: a + (np.asarray(b) - a) * np.clip(t, 0, 1)[:, None]
step = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))
rgb = lambda h: np.array([int(h[i:i+2], 16) for i in (0, 2, 4)], np.float32) / 255
def ramp(t, *stops):
    at = np.array([s[0] for s in stops]); c = np.array([rgb(s[1]) for s in stops]); return np.stack([np.interp(t, at, c[:, k]) for k in range(3)], -1).astype(np.float32)
lum = lambda c: c @ np.array([.3, .59, .11], np.float32)
_noise = ndimage.gaussian_filter(np.random.default_rng(5).normal(size=(1024, 1024)), 1.2, mode="wrap").astype(np.float32); _noise /= _noise.std()
def noise(x, y): return _noise[(np.asarray(y) % 1024).astype(int), (np.asarray(x) % 1024).astype(int)]
def toward(im, mean, std, k=1.):
    m, s = im.reshape(-1, 3).mean(0), im.reshape(-1, 3).std(0); return np.clip(im + k * ((im - m) * (std / s) + mean - im), 0, 1)

def filled(im, shrink=5):
    """The object without its background: whatever lies beside it takes the nearest colour of the object."""
    hi, lo = im.max(2), im.min(2); m = ndimage.binary_fill_holes(ndimage.binary_opening(hi - lo > .22, iterations=3)); m &= hi - lo > .14; m = ndimage.binary_erosion(m, iterations=shrink)
    at = ndimage.distance_transform_edt(~m, return_indices=True)[1]; out = im[at[0], at[1]]; soft = cv2.GaussianBlur(out, (0, 0), 6); return np.where(m[..., None], im, soft)
front, side, back = [filled(pic('pumpkin-' + n)) for n in ('front', 'side', 'back')]
PLUM, SPREAD = rgb('592e5c'), np.array([.085, .055, .075], np.float32)      # the planks of the concept

def clean_wood():
    """The front and the back of the box, with brass painted out. What is under a cap is never seen."""
    f, b = pic('box-front'), pic('box-back'); k = f.shape[1] / 1932
    # Back picture: 1932 wide as well; its wood goes from 897 to 1140 of 400-pixel thumbs, measured here.
    def wood(im):
        hsv = cv2.cvtColor((im * 255).astype(np.uint8), cv2.COLOR_RGB2HSV); m = (hsv[..., 0] > 125) & (hsv[..., 1] > 60); m = ndimage.binary_opening(m, iterations=3); l, n = ndimage.label(m); m = l == 1 + np.argmax(ndimage.sum(m, l, range(1, n + 1)))
        return m
    mb = wood(b); rows = np.where(mb[int(b.shape[0] * .55)])[0]; x0, x1 = rows[0], rows[-1]
    return f, b, (x0 / k, x1 / k)
boxf, boxb, (BX0, BX1) = clean_wood()
SX, SY = .30 / 1157, shape.TOP / 1005
# The back picture on the frame of the front one.
def find_bottom(im):
    col = im[:, int((BX0 + BX1) / 2 * im.shape[1] / 1932)]; hsv = cv2.cvtColor((col[None] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)[0]; y = np.where(hsv[:, 1] > 60)[0]; return y[-1] * 1932 / im.shape[0]
BY1 = find_bottom(boxb)
gx, gy = np.meshgrid(np.arange(1932, dtype=np.float32), np.arange(1932, dtype=np.float32)); kb = boxb.shape[1] / 1932
back_on_front = cv2.remap(boxb, (((gx - 283) / 1157 * (BX1 - BX0) + BX0) * kb).astype(np.float32), (((gy - 1505) * (BX1 - BX0) / 1157 + BY1) * kb).astype(np.float32), cv2.INTER_LINEAR)
boxf = cv2.resize(boxf, (1932, 1932), interpolation=cv2.INTER_AREA)
star = np.zeros((1932, 1932), np.float32); cv2.circle(star, (863, 955), 150, 1, -1); star = cv2.GaussianBlur(star, (0, 0), 6)[..., None]; beside = np.roll(boxf, 292, 1)   # the same planks, a little to the left
def caps_out(im):
    m = np.zeros((1932, 1932), np.uint8)
    for x, y, sx, sy in ((270, 497, 1, 1), (1454, 497, -1, 1), (270, 1510, 1, -1), (1454, 1510, -1, -1)): cv2.fillPoly(m, [np.array([(x - sx*8, y - sy*8), (x + sx*200, y - sy*8), (x + sx*200, y + sy*80), (x + sx*108, y + sy*200), (x - sx*8, y + sy*200)])], 1)
    s = cv2.resize((im * 255).astype(np.uint8), (483, 483), interpolation=cv2.INTER_AREA); q = cv2.resize(cv2.inpaint(s, cv2.resize(m, (483, 483)), 4, cv2.INPAINT_TELEA), (1932, 1932)).astype(np.float32) / 255
    return np.where(m[..., None] > 0, q, im)
plain_front = toward(caps_out(boxf * (1 - star) + beside * star)[505:1500, 290:1435], PLUM, SPREAD, .8); plain_back = toward(caps_out(back_on_front)[505:1500, 290:1435], PLUM, SPREAD, .8)
lid_top = toward(pic('lid-flat2'), PLUM * 1.02, SPREAD, .8); opened = filled(pic('box-open'), 3)
lid_band = toward(pic('box-front')[int(415 * 2048 / 1932):int(490 * 2048 / 1932), int(300 * 2048 / 1932):int(1430 * 2048 / 1932)], PLUM * 1.03, SPREAD, .8)
def homography(src, dst): return cv2.findHomography(np.array(src, np.float32), np.array(dst, np.float32))[0]
I, L = shape.LID_HALF - .030, shape.LID_HALF
frame_at = homography([(-I, I), (I, I), (I, -I), (-I, -I), (-L, L), (L, L), (L, -L), (-L, -L)], [(710, 602), (1379, 677), (1215, 1194), (540, 1117), (666, 556), (1456, 642), (1258, 1240), (481, 1153)])
J = I * (I - .0075) / I
cloth_at = homography([(-J, J), (J, J), (J, -J), (-J, -J)], [(731, 637), (1368, 703), (1194, 1187), (563, 1117)])
def through(H, p): q = np.column_stack([p, np.ones(len(p))]) @ H.T; return q[:, :2] / q[:, 2:]
gx, gy = np.meshgrid(np.linspace(-J, J, 700), np.linspace(J, -J, 700)); q = through(cloth_at, np.column_stack([gx.ravel(), gy.ravel()])); cloth = sample(opened, q[:, 0], q[:, 1], opened.shape[1]).reshape(700, 700, 3)
flat = cv2.GaussianBlur(cloth, (0, 0), 60); weave = np.clip(cloth - flat + flat.reshape(-1, 3).mean(0), 0, 1)[60:640, 60:640]


# ---------- materials: each gives colour, height in metres, roughness, metal and glow ----------
G = np.degrees(shape.GROOVES)
def body_pixels(im, which, phi, s):
    P = shape.skin(phi, s)
    if which == 'front': return sample(im, *shape.to_px(P[:, 0], P[:, 1]))
    y = (P[:, 1] - .4535) / .2222
    if which == 'side': return sample(im, 964 - P[:, 2] / shape.A * 596, 1818 - y * 1262)
    return sample(im, 949 + P[:, 0] / shape.A * -738, 1776 - y * 1222)
def pumpkin(x, N, P, tx):
    phi, s = x[:, 0], x[:, 1]; d = np.degrees((phi + np.pi) % (2*np.pi) - np.pi); ad = np.abs(d); sign = np.where(d < 0, -1, 1)
    soft = lambda v, lo, hi: lo + (hi - lo) * (lambda t: np.clip(t, 0, 1) - .5 * np.clip(.15 - np.abs(np.clip(t, 0, 1)), 0, 1) * 0)((v - lo) / (hi - lo))
    top = .72 * np.pi
    f = body_pixels(front, 'front', phi, soft(s, .15 * np.pi, top))
    there = np.interp(ad, [26, 54, 80, 108, 132, 158], [22, 46, 76, 114, 140, 161])
    sd = body_pixels(side, 'side', np.radians(there), soft(s, .15 * np.pi, np.where((there > 62) & (there < 106), .645, .80) * np.pi))
    b = body_pixels(back, 'back', phi, soft(s, .13 * np.pi, .80 * np.pi))
    c = mix(mix(f, sd, step(52, 56, ad)), b, step(130, 134, ad))
    t, wide = shape.rib(phi, s); groove = np.exp(-((1 - np.abs(t)) * wide / .05) ** 2)
    calm = np.exp(-((ad - 26) / 9) ** 2) * np.exp(-((P[:, 1] - shape.FACE) / .026) ** 2); c = c * (1 - .22 * groove * (1 - calm))[:, None]; c = np.clip((c - .5) * 1.04 + .5, 0, 1); c[:, 2] *= .92
    # A rounded rim where the face is cut.
    h = (lum(c) - lum(blur_on_patch(c, tx, 5))) * .0045 - .0016 * np.exp(-((1 - np.abs(t)) * wide / .03) ** 2)
    return c, h, .55 + .10 * groove, 0., None
def ear_front(x, N, P, tx):
    c = sample(front, *shape.to_px(x[:, 0], x[:, 1])); return c, (lum(c) - lum(blur_on_patch(c, tx, 5))) * .003, .5, 0., None
def ear_back(x, N, P, tx):
    fx, fy = shape.to_px(x[:, 0], x[:, 1]); c = sample(back, 949 - x[:, 0] / shape.A * 738 * .985, 1776 - (1790 - fy) * (1776 - 377) / (1790 - 405)); return c, (lum(c) - lum(blur_on_patch(c, tx, 5))) * .003, .5, 0., None
def green(x, N, P, tx):
    fx, fy = shape.to_px(x[:, 0], x[:, 1]); f = sample(front, fx, fy); b = sample(back, 949 - x[:, 0] / shape.A * 738 * .985, 1776 - (1790 - fy) * (1776 - 142) / (1790 - 155))
    ok = lambda c: step(.0, .06, c[:, 1] - np.maximum(c[:, 2], c[:, 0] * .88) - .06)          # where the picture is green at all
    c = mix(f, b, step(.15, -.15, N[:, 2])); m = ok(c); plain = ramp(.5 + .4 * N[:, 1] + .04 * noise(x[:, 0] * 9000, x[:, 1] * 2500), (0, '3c4a10'), (.5, '66791c'), (1, '97a83a'))
    c = mix(plain, c, m); return c, (lum(c) - lum(blur_on_patch(c, tx, 4))) * .004, .5, 0., None
def cut(x, N, P, tx):
    v = np.clip(x[:, 0], 0, 1); lit = np.clip(.5 + .5 * N[:, 1], 0, 1); c = ramp(np.clip(v * .62 + lit * .55 - .05, 0, 1), (0, 'a84206'), (.35, 'd8640a'), (.65, 'ff8c1a'), (1, 'ffab30'))
    c = c * (1 + .03 * noise(x[:, 3] * 900, v * 40))[:, None]; c = mix(c, rgb('ffa23a'), np.exp(-(v / .08) ** 2) * .5)
    return c, 0 * v, .55, 0., c ** 1.6 * (.16 + .62 * v ** 1.2 * (.4 + .6 * lit))[:, None]
def glow(x, N, P, tx):
    low = shape.px(0, 1540)[1]; lip = shape.px(0, 1320)[1]; eye0, eye1 = shape.px(0, 1115)[1], shape.px(0, 850)[1]; y = x[:, 1]
    eyes = ramp((y - eye0 + .006) / (eye1 - eye0), (0, 'fff85a'), (.45, 'ffe420'), (1, 'ffb208')); mouth = ramp((y - low) / (lip - low) + .35 * (np.abs(x[:, 0]) / .07) ** 3, (0, 'fff54e'), (.35, 'ffd316'), (.75, 'f79a0a'), (1, 'd2650a'))
    c = mix(mouth, eyes, step(lip + .002, eye0 - .012, y)); return c, 0 * y, .8, 0., c ** 2.0 * [1, .8, .45] * .95
def fang(x, N, P, tx):
    c = sample(front, *shape.to_px(-np.abs(x[:, 0]), x[:, 1])); c = mix(ramp(np.clip(N[:, 2], 0, 1), (0, 'f09a10'), (1, 'ffe838')), c, step(.45, .6, c[:, 1]) * .6 * (N[:, 2] > .3)); return c, 0 * x[:, 0], .6, 0., c ** 2 * .75
def plank_height(px_, py_, c, tx):
    lines = np.min([np.abs(py_ - q) for q in (727, 963, 1195, 1413)], 0); lines = np.where((px_ > 392) & (px_ < 1329), lines, 99); posts = np.minimum(np.abs(px_ - 392), np.abs(px_ - 1329))
    return (lum(c) - lum(blur_on_patch(c, tx, 4))) * .0035 - .0016 * np.exp(-(lines / 5) ** 2) - .0008 * np.exp(-(posts / 5) ** 2)
def plank(im):
    def f(x, N, P, tx):
        px_, py_ = np.clip(861.5 + x[:, 0] / SX, 296, 1428), np.clip(1505 - x[:, 1] / SY, 512, 1493); c = sample(im, (px_ - 290), (py_ - 505), im.shape[1]); return c, plank_height(px_, py_, c, tx), .56, 0., None
    return f
def rim(x, N, P, tx):
    u = (x[:, 0] + .1455) / .291; v = (x[:, 2] - .1235) / .022; c = sample(lid_top, 60 + u * 1812, 1765 + v * 150); return c * 1.06, (lum(c) - lum(blur_on_patch(c, tx, 4))) * .003, .55, 0., None
def lidtop(x, N, P, tx):
    px_, py_ = [966 + q / .1555 * 958 for q in (x[:, 0], -x[:, 1])]; c = sample(lid_top, np.clip(px_, 12, 1920), np.clip(py_, 12, 1920))
    lines = np.min([np.abs(py_ - q) for q in (591, 963, 1338)], 0); lines = np.where((px_ > 183) & (px_ < 1750), lines, 99); box_ = np.abs(np.maximum(np.abs(px_ - 966), np.abs(py_ - 966)) - 783); mitre = np.where(np.maximum(np.abs(px_ - 966), np.abs(py_ - 966)) > 783, np.abs(np.abs(px_ - 966) - np.abs(py_ - 966)), 99)
    return c, (lum(c) - lum(blur_on_patch(c, tx, 4))) * .003 - .0016 * np.exp(-(np.minimum(lines, box_) / 6) ** 2) - .0007 * np.exp(-(mitre / 5) ** 2), .56, 0., None
def lidrim(x, N, P, tx):
    im = lid_band; u = (x[:, 0] / .30) % 2; u = np.where(u > 1, 2 - u, u); v = np.clip((.300 - x[:, 1]) / .027, 0, 1); c = sample(im, u * (im.shape[1] - 8) + 4, v * (im.shape[0] - 8) + 4, im.shape[1]); return c, (lum(c) - lum(blur_on_patch(c, tx, 4))) * .003, .56, 0., None
def candle(c, much):
    """The light of the pumpkin on the cloth, so that a gap under the lid shines."""
    return rgb('ff8426') ** 1.3 * (np.clip(much, 0, 1) * (.45 + .55 * lum(c) / max(float(lum(c).mean()), 1e-3)))[:, None]
def lidinside(x, N, P, tx):
    far = np.max(np.abs(x[:, :2]), 1); q = through(frame_at, x[:, :2]); wood = sample(opened, q[:, 0], q[:, 1], opened.shape[1]); q = through(cloth_at, np.clip(x[:, :2], -J, J)); cl = sample(opened, q[:, 0], q[:, 1], opened.shape[1])
    wood = mix(wood, toward(wood, PLUM * 1.1, SPREAD), np.full(len(x), .6)); inner = far < I; well = (far < I) & (far > J)
    c = np.where(inner[:, None], cl, wood); c[well] = (wood * .55)[well]; c = mix(c, c * .6, inner * np.exp(-((J - far) / .006) ** 2))
    h = (lum(c) - lum(blur_on_patch(c, tx, 3))) * np.where(inner, .004, .003); return c, np.where(well, 0, h), np.where(inner, .85, .56), 0., candle(c, np.where(inner, .50 * (1 - .72 * step(.03, .135, np.hypot(x[:, 0], x[:, 1]))), 0))
def tile(u, v, per=.25):
    k = weave.shape[0] - 1; f = lambda q: (lambda t: np.where(t > 1, 2 - t, t) * k)((q / per) % 2); return sample(weave, f(u), f(v), weave.shape[1])
def clothwall(x, N, P, tx):
    c = tile(x[:, 0] + .125, x[:, 1]); d = .45 + .55 * step(.0, .24, x[:, 1]); edge = 1 - .35 * step(.1, .124, np.abs(x[:, 0])); return c * (d * edge)[:, None], (lum(c) - lum(blur_on_patch(c, tx, 3))) * .004, .85, 0., candle(c, .46 * step(.06, .262, x[:, 1]) * (1 - .5 * step(.04, .124, np.abs(x[:, 0]))))
def clothfloor(x, N, P, tx):
    c = tile(x[:, 0] + .125, x[:, 1] + .125); r = np.max(np.abs(x[:, :2]), 1); return c * (.50 - .15 * step(.08, .124, r))[:, None], (lum(c) - lum(blur_on_patch(c, tx, 3))) * .004, .85, 0., None
BRASS = ((0, '5e3a10'), (.3, '9a6a1e'), (.55, 'c9953a'), (.78, 'e9bf62'), (.93, 'fbe49c'), (1, 'fff3c4'))
MET, ROU = .6, .34
def coil(x, N, P, tx):
    ph = x[:, 0]; n_out, n_up = np.cos(ph), -np.sin(ph) * np.sign(COIL_UP); lit = .5 + .5 * (n_out * .45 + n_up * .78) / .9
    lit = np.clip(lit, 0, 1); t = .10 + .55 * lit ** 1.1 + .33 * np.exp(-((lit - .86) / .07) ** 2) - .10 * np.exp(-((lit - .62) / .08) ** 2) + .08 * np.exp(-((lit - .12) / .1) ** 2) + .012 * noise(x[:, 1] * 300, ph * 60)
    return ramp(t, *BRASS), 0 * ph, ROU - .04, MET + .1, None
def brass(x, N, P, tx):
    # Lit softly from above and a little from the front, as in the pictures.
    lit = np.clip(.5 + .5 * (N @ np.array([.15, .8, .45])), 0, 1); t = .16 + .50 * lit + .28 * np.exp(-((lit - .85) / .08) ** 2) + .014 * noise(x[:, 0] * 30000, x[:, 1] * 3000); return ramp(t, *BRASS), 0 * t, ROU, MET, None
def plate(x, N, P, tx):
    r = np.hypot(x[:, 0], x[:, 1]); an = np.arctan2(x[:, 1], x[:, 0]); t = .50 + .10 * np.sin(an) + .05 * np.cos(an * 2 + 1) + .30 * np.exp(-((r - .0440) / .0016) ** 2) - .25 * np.exp(-((r - .0395) / .0022) ** 2) - .3 * step(.021, .0155, r) - .2 * step(.0475, .052, r) + .02 * noise(r * 30000, an * 20)
    for q in (90, 210, 330): d = np.hypot(x[:, 0] - .033 * np.cos(np.radians(q)), x[:, 1] - .033 * np.sin(np.radians(q))); t = t - .25 * np.exp(-((d - .0055) / .0016) ** 2)
    return ramp(t, *BRASS), -.0007 * np.exp(-((r - .0395) / .0016) ** 2), ROU, MET, None
def cap(kind):
    def f(x, N, P, tx):
        u, v, low = x[:, 0], x[:, 1], x[:, 2]; c = sample(boxf, 1453 - np.maximum(u - .001, .003) / SX, 501 + np.maximum(v, .0035) / SX if kind == 'top' else 1507 - np.maximum(v, .0045) / SX); gold = step(.03, .10, c[:, 0] - c[:, 2] - .12); c = mix(np.broadcast_to(rgb('a8741f'), c.shape), c, gold)
        c = c * (1 - .45 * low)[:, None]; return c, -.0012 * low + (lum(c) - lum(blur_on_patch(c, tx, 4))) * .002 * step(.006, .012, np.minimum(u, v)), ROU + .04, MET, None
    return f
def starry(x, N, P, tx):
    c = sample(boxf, 863 + x[:, 0] / .0345 * 130, 965 - (x[:, 1] - .1475) / .0345 * 135); gold = step(.03, .10, c[:, 0] - c[:, 2] - .12); c = mix(np.broadcast_to(rgb('8a5c18'), c.shape), c, gold); return c, 0 * x[:, 0], ROU, MET, None
def rivet(x, N, P, tx): return sample(boxf, 1372 + np.clip(x[:, 0], -1, 1) * 24, 603 - np.clip(x[:, 1], -1, 1) * 24) * (1 - .4 * step(1, 1.5, np.hypot(x[:, 0], x[:, 1])))[:, None], 0 * x[:, 0], ROU, MET, None
def knob(x, N, P, tx):
    cr = pic('crank'); hsv = cv2.cvtColor((cr * 255).astype(np.uint8), cv2.COLOR_RGB2HSV); m = ((hsv[..., 0] < 9) | (hsv[..., 0] > 172)) & (hsv[..., 1] > 110); m = ndimage.binary_opening(m, iterations=6); ys, xs = np.where(m); cx, cy, r = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2, (ys.max() - ys.min()) / 2
    k = .0325 / .93; c = sample(cr, cx + x[:, 0] / k * r, cy - x[:, 1] / k * r, cr.shape[1]); return c, (lum(c) - lum(blur_on_patch(c, tx, 4))) * .003, .35, 0., None
def under(x, N, P, tx): c = sample(lid_top, 300 + x[:, 0] * 4000 + 600, 380 + x[:, 1] * 1000); return c * .6, 0 * x[:, 0], .7, 0., None
MATS = {'pumpkin': pumpkin, 'ear front': ear_front, 'ear back': ear_back, 'stem': green, 'leaf': green, 'leaf edge': green, 'petiole': green, 'cut': cut, 'glow': glow, 'fang': fang, 'rim': rim, 'lid top': lidtop, 'lid rim': lidrim, 'lid inside': lidinside,
        'cloth': clothwall, 'cloth floor': clothfloor, 'coil': coil, 'brass': brass, 'brass plate': plate, 'star': starry, 'rivet': rivet, 'knob': knob, 'under': under}


def blur_on_patch(c, tx, sigma):
    """Blurs a colour over the texture without mixing in what lies beside the island."""
    y, x = tx; y0, x0 = y.min(), x.min(); w = np.zeros((y.max() - y0 + 1, x.max() - x0 + 1), np.float32); im = np.zeros((*w.shape, 3), np.float32); w[y - y0, x - x0] = 1; im[y - y0, x - x0] = c
    return (cv2.GaussianBlur(im, (0, 0), sigma) / np.maximum(cv2.GaussianBlur(w, (0, 0), sigma), 1e-3)[..., None])[y - y0, x - x0]


def raster(p):
    """Every texture pixel of an island, with what the painter wants to know there. A little over the edge too."""
    X = np.column_stack([p.aux, p.N, p.P]).astype(np.float32); ys, xs, v = [], [], []
    for f in p.F:
        t = p.tex[f]; d = (t[1, 0] - t[0, 0]) * (t[2, 1] - t[0, 1]) - (t[2, 0] - t[0, 0]) * (t[1, 1] - t[0, 1])
        if abs(d) < 1e-9: continue
        x0, y0 = np.floor(t.min(0) - .6).astype(int); x1, y1 = np.ceil(t.max(0) + .6).astype(int); gx, gy = np.meshgrid(np.arange(max(x0, 0), min(x1, SIZE)), np.arange(max(y0, 0), min(y1, SIZE))); qx, qy = gx + .5 - t[0, 0], gy + .5 - t[0, 1]
        b = (qx * (t[2, 1] - t[0, 1]) - qy * (t[2, 0] - t[0, 0])) / d; c = (qy * (t[1, 0] - t[0, 0]) - qx * (t[1, 1] - t[0, 1])) / d; e = .75 * np.array([np.hypot(*(t[2] - t[1])), np.hypot(*(t[2] - t[0])), np.hypot(*(t[1] - t[0]))]) / abs(d)
        m = (1 - b - c > -e[0]) & (b > -e[1]) & (c > -e[2]); b, c = b[m], c[m]; ys.append(gy[m]); xs.append(gx[m]); v.append((1 - b - c)[:, None] * X[f[0]] + b[:, None] * X[f[1]] + c[:, None] * X[f[2]])
    return np.concatenate(ys), np.concatenate(xs), np.concatenate(v)


parts = shape.everything(); scale = glb.pack(parts, SIZE)
c0 = next(p for p in parts if p.name == 'coil 0'); k_ = np.argmin(np.abs(c0.aux[:, 0] - np.pi / 2)); COIL_UP = -c0.N[k_, 1]
# Soft shadows where parts come close, from Blender. Only the first of several patches on one place counts.
with tempfile.TemporaryDirectory() as tmp:
    keep = [(p, p.tex) for p in parts]
    for p in parts:
        if p.info.get('copy'): p.tex = p.tex + 9 * SIZE
    glb.write(tmp + '/m.glb', parts, SIZE)
    for p, t in keep: p.tex = t
    r = subprocess.run([arg.blender, '-b', '-P', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ao.py'), '--', tmp + '/m.glb', tmp + '/ao.png'], capture_output=True, text=True)
    if not os.path.exists(tmp + '/ao.png'): raise SystemExit(r.stdout[-2000:] + r.stderr[-2000:])
    ao = cv2.resize(cv2.GaussianBlur(cv2.imread(tmp + '/ao.png')[..., 0].astype(np.float32) / 255, (0, 0), 1.4), (SIZE, SIZE), interpolation=cv2.INTER_CUBIC)
colour, light, height, orm, owner = np.zeros((SIZE, SIZE, 3), np.float32), np.zeros((SIZE, SIZE, 3), np.float32), np.zeros((SIZE, SIZE), np.float32), np.zeros((SIZE, SIZE, 3), np.float32), np.zeros((SIZE, SIZE), np.int32)
slope = np.zeros((SIZE, SIZE, 2), np.float32)
for k, p in enumerate(parts):
    if p.info.get('copy'): continue
    y, x, v = raster(p); n = p.aux.shape[1]; N = v[:, n:n+3]; N = N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-6); tx = (y, x)
    f = plank(plain_front) if p.name == 'side front' else plank(plain_back) if p.mat == 'plank' else cap('top' if p.key == 'cap 1' else 'low') if p.mat == 'brass cap' else MATS[p.mat]
    c, h, ro, me, gl = f(v[:, :n], N, v[:, n+3:n+6], tx)
    o = ao[y, x]; lit = p.mat in ('glow', 'fang', 'cut'); inside = p.mat in ('cloth', 'cloth floor'); dark = np.ones(len(y)) if lit or inside else .42 + .58 * np.clip(o * 1.05, 0, 1) ** 1.1
    warm = np.stack([dark ** .82, dark, dark ** .92], -1) if p.bone != 'Box' else dark[:, None]
    colour[y, x] = np.clip(c * warm, 0, 1); orm[y, x] = np.column_stack([np.where(lit, 1, o), np.broadcast_to(ro, y.shape), np.broadcast_to(me, y.shape)]); owner[y, x] = k + 1
    if gl is not None: light[y, x] = np.clip(gl, 0, 1)
    H = np.zeros((y.max() - y.min() + 3, x.max() - x.min() + 3), np.float32); W = H.copy(); H[y - y.min() + 1, x - x.min() + 1] = np.broadcast_to(h, y.shape); W[y - y.min() + 1, x - x.min() + 1] = 1
    far = ndimage.distance_transform_edt(W == 0, return_indices=True)[1]; H = cv2.GaussianBlur(H[far[0], far[1]], (0, 0), .8); gy, gx = np.gradient(H); s = p.info['scale']
    slope[y, x] = np.column_stack([gx[y - y.min() + 1, x - x.min() + 1], gy[y - y.min() + 1, x - x.min() + 1]]) * s
n = np.dstack([-slope[..., 0], slope[..., 1], np.ones((SIZE, SIZE))]); n /= np.linalg.norm(n, axis=2, keepdims=True)     # green points up in the picture, as glTF wants
# Colours run on past the edge of each island, so that no seam shows from far away.
at = ndimage.distance_transform_edt(owner == 0, return_indices=True)[1]
for im in (colour, light, orm, n): im[:] = im[at[0], at[1]]
enc = lambda im, q: cv2.imencode('.jpg', cv2.cvtColor((np.clip(im, 0, 1) * 255 + .5).astype(np.uint8), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, q, cv2.IMWRITE_JPEG_SAMPLING_FACTOR, cv2.IMWRITE_JPEG_SAMPLING_FACTOR_444])[1].tobytes()
images = {'colour': (enc(colour, 92), 'image/jpeg'), 'metal': (enc(orm, 88), 'image/jpeg'), 'normal': (enc(n * .5 + .5, 92), 'image/jpeg'), 'glow': (enc(light, 88), 'image/jpeg')}
tris, points = glb.write(arg.out, parts, SIZE, images)
if arg.maps:
    for k, (d, _) in images.items(): open(f'{arg.maps}/{k}.jpg', 'wb').write(d)
print(f'{tris} triangles, {points} points, {len(shape.BONES)} bones, {scale:.0f} pixels per metre, {os.path.getsize(arg.out) / 1e6:.1f} MB')
