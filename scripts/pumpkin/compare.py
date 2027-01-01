"""Lays the model over the concept picture through the same camera and measures how well the outlines agree.

    python compare.py <out.png>

The box is a cube of known size, so it gives the camera. The artist drew pumpkin and coil a little beside the
middle of the box, where the pumpkin would not fit in; here they are moved there for the comparison only.
"""
import os, sys
import numpy as np, cv2
from scipy import ndimage
from scipy.optimize import minimize
import shape

HERE = os.path.dirname(os.path.abspath(__file__)); Z = 4
def turn(y, p, r): return shape.turn((0, 0, 1), np.degrees(r)) @ shape.turn((1, 0, 0), np.degrees(p)) @ shape.turn((0, 1, 0), -np.degrees(y))
def project(c, P):
    """c: turned, from above, rolled, left, up, away, focal length in pixels of the full picture."""
    X = P @ turn(*c[:3]).T + [c[3], c[4], -c[5]]; return np.stack([840 + c[6] * 1e4 * X[:, 0] / -X[:, 2], 1120 - c[6] * 1e4 * X[:, 1] / -X[:, 2]], -1)
def load(n, z): im = cv2.imread(f'{HERE}/pictures/{n}.jpg'); return cv2.resize(im, None, fx=1/z, fy=1/z, interpolation=cv2.INTER_AREA)
def biggest(m): l, n = ndimage.label(m); return l == 1 + np.argmax(ndimage.sum(m, l, range(1, n + 1)))
iou = lambda a, b: float((a & b).sum() / (a | b).sum())


class Picture:
    def __init__(s, z):
        s.z = z; im = load('concept', z); s.im = im; h, sat, val = [cv2.cvtColor(im, cv2.COLOR_BGR2HSV)[..., k].astype(int) for k in range(3)]; s.shape = im.shape[:2]; y, x = np.mgrid[:s.shape[0], :s.shape[1]] * z
        green = ndimage.binary_opening((sat > 70) & (h >= 23) & (h < 70) & (y < 268) & (val < 215) & (x > 640))
        s.orange = biggest(ndimage.binary_fill_holes((sat > 120) & (val > 90) & (h < 31) & (y < 836) & ~((y > 815) & (abs(x - 880) < 75))) & ~green); s.green = green
        s.window = (y > 836) & (y < 1372) & (x > 600) & (x < 1000); brass = (sat > 90) & (h > 8) & (h < 32) & s.window & ~((y > 1140) & (x < 655) & (y < 1190)); s.coil = s.outline(ndimage.binary_opening(brass))
        o = load('box-open', z).astype(int); bg = np.median(o[:int(400 / z)].reshape(-1, 3), 0); d = np.abs(o - bg).max(2); s.box = biggest(ndimage.binary_fill_holes(ndimage.binary_opening((d > 60) | (o.max(2) - o.min(2) > 45), iterations=1)))
        s.above = (y < 1180) & (x > 480); s.stemline = y < 268
        ear = lambda p: cv2.fillPoly(np.zeros(s.shape, np.uint8), [(np.array(p) / z).astype(np.int32)], 1) > 0
        s.ears = ear([(455, 420), (500, 345), (600, 278), (690, 262), (640, 100), (440, 100)]) | ear([(930, 262), (1010, 290), (1110, 340), (1185, 425), (1200, 100), (960, 100)])
    def outline(s, m):
        """The coil as a column: its left and right edge over the height of one turn."""
        x = np.arange(m.shape[1]); m = m & s.window; has = m.any(1); lo, hi = np.where(has, np.argmax(m, 1), 1e6), np.where(has, m.shape[1] - 1 - np.argmax(m[:, ::-1], 1), -1); k = int(132 / s.z)
        lo, hi = ndimage.minimum_filter1d(lo, k), ndimage.maximum_filter1d(hi, k); return (x >= lo[:, None]) & (x <= hi[:, None]) & s.window & (np.arange(m.shape[0])[:, None] * s.z > 860)
    def draw(s, c, parts, move=lambda P: P):
        m = np.zeros(s.shape, np.uint8)
        for p in parts:
            q = np.round(project(c, move(p.P)) / s.z * 16).astype(np.int32)
            for t in p.F: cv2.fillConvexPoly(m, q[t], 1, shift=4)
        return m > 0


parts = shape.everything(); stem = [p for p in parts if p.bone in ('Stem', 'Leaf')]; head = [p for p in parts if p.bone in ('Pumpkin', 'Left ear', 'Right ear')]; coil = [p for p in parts if p.name.startswith('coil')]; box = [p for p in parts if p.bone in ('Box', 'Lid', 'Crank') and p not in coil]
TOP = np.array([0, shape.NECK, 0])
def measure(pic, x):
    c = x[:7]; tilt = shape.turn((0, 0, 1), x[8]); head_at = lambda P: (P - TOP) @ tilt.T + TOP + [x[7], 0, 0]; b = pic.draw(c, box); g = pic.draw(c, stem, head_at); o = pic.draw(c, head, head_at); o2 = o & ~(g & ~pic.orange & pic.stemline); k = pic.outline(pic.draw(c, coil, lambda P: P + [x[9], 0, 0]) & pic.window & ~o)
    return {'box': iou(b & ~pic.above, pic.box & ~pic.above), 'lid': iou(b & pic.above, pic.box & pic.above), 'pumpkin': iou(o2 & ~pic.ears, pic.orange & ~pic.ears), 'ears': iou(o2 & pic.ears, pic.orange & pic.ears), 'coil': iou(k, pic.coil), 'pumpkin with its ears': iou(o2, pic.orange)}, (b, g, o, k)


if __name__ == '__main__':
    small = Picture(Z); x = np.array([.2763, .2299, -.0280, -.0346, -.3287, 3.9402, 1.0328, .010, 1.7, .0075])
    start = [.01, .01, .004, .004, .004, .05, .015, .003, 1., .003]
    cost = lambda q: -sum(v * (1.5 if k == 'ears' else 1) for k, v in measure(small, q)[0].items())
    r = minimize(cost, x, method='Nelder-Mead', options=dict(initial_simplex=np.vstack([x, x + np.diag(start)]), maxfev=int(os.environ.get('TRIES', 260)))); full = Picture(2); n, (b, g, o, k) = measure(full, r.x)
    print({a: round(v, 3) for a, v in n.items()}); print('camera', np.round(r.x, 4).tolist())
    edge = lambda m: cv2.dilate(m.astype(np.uint8), np.ones((3, 3), np.uint8)) - m.astype(np.uint8) > 0
    out = full.im.copy()
    for m, colour in ((full.box, (255, 255, 255)), (b, (255, 120, 0)), (full.orange, (255, 255, 255)), (o, (255, 120, 0)), (k, (255, 120, 0)), (full.coil, (255, 255, 255))): out[edge(m)] = colour
    for q in range(0, out.shape[1], 50): out[:, q] = out[:, q] // 4 * 3 + 50
    for q in range(0, out.shape[0], 50): out[q] = out[q] // 4 * 3 + 50
    if len(sys.argv) > 1: cv2.imwrite(sys.argv[1], out)
