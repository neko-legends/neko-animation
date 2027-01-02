"""The human body in `public/body/person.bin`, and how its skin goes with its bones. Used by `src/core/weights.ts`.

The Momentum Human Rig (MHR) was made from scans of people. It knows how a body changes shape when it bends: a knee stays
thick, a seat goes round. A game has to do with four joints for each point of the skin. So this bends the body 400 times and
finds, for each point, the four joints and how much of each that come closest to where the point really goes. It does that
for the bare joints, for characters with joints that turn half as far, and for all helper bones of `src/core/helpers.ts`.

    python make.py MHR_CODE MHR_DATA ../../public/body/person.bin
"""
import json, math, struct, sys, zlib
import numpy as np
from scipy import sparse
from scipy.optimize import least_squares, nnls
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

R = math.radians
POINTS_PER_METRE, TEST_UNITS = 16000, 10000
FAR = .0015      # what it costs to hang on a bone that is farther away than the nearest one
KNEE = .47       # a knee turns a little behind its middle, not near the front as in MHR: this part of the way from back to front

# ---------- the joints ----------
BONES = {'center:hips': 'root', 'center:spine1': 'c_spine1', 'center:spine2': 'c_spine2', 'center:spine3': 'c_spine3', 'center:neck': 'c_neck', 'center:head': 'c_head'}
PARENT_OF = {'center:spine1': 'center:hips', 'center:spine2': 'center:spine1', 'center:spine3': 'center:spine2', 'center:neck': 'center:spine3', 'center:head': 'center:neck'}
CHILD_OF = {'center:hips': 'center:spine1', 'center:spine1': 'center:spine2', 'center:spine2': 'center:spine3', 'center:spine3': 'center:neck', 'center:neck': 'center:head'}
ALSO = {}        # joints of MHR that are one joint here
# Helpers copy the joint below and hang from the one above, but go only a part of the way: name, above, below, share of a bend,
# share of a twist, and the two joints the twist goes along.
HALVES = []      # those that go half of both
HELPERS = []     # all that `src/core/helpers.ts` adds. Chosen one by one: always the one that brought the skin nearest to the real body
for side, s in (('left', 'l'), ('right', 'r')):
    for name, joint in (('shoulder', 'clavicle'), ('upperArm', 'uparm'), ('lowerArm', 'lowarm'), ('hand', 'wrist'), ('upperLeg', 'upleg'), ('lowerLeg', 'lowleg'), ('foot', 'subtalar'), ('toes', 'ball')):
        BONES[f'{side}:{name}'] = f'{s}_{joint}'
    for a, b in (('shoulder', 'upperArm'), ('upperArm', 'lowerArm'), ('lowerArm', 'hand'), ('upperLeg', 'lowerLeg'), ('lowerLeg', 'foot'), ('foot', 'toes')):
        CHILD_OF[f'{side}:{a}'] = f'{side}:{b}'
    ALSO |= {f'{s}_{j}': f'{side}:foot' for j in ('foot', 'talocrural', 'transversetarsal')}
    HALVES += [(f'{side}:{name}', up if ':' in up else f'{side}:{up}', f'{side}:{low}', .5, .5, f'{side}:{low}', CHILD_OF[f'{side}:{low}']) for name, up, low in (('seat', 'center:hips', 'upperLeg'), ('knee', 'upperLeg', 'lowerLeg'), ('plate', 'shoulder', 'upperArm'), ('elbow', 'upperArm', 'lowerArm'))]
    HELPERS += [(f'{side}:{name}', up if ':' in up else f'{side}:{up}', f'{side}:{low}', bend, twist, f'{side}:{a}', f'{side}:{b}') for name, up, low, bend, twist, a, b in (
        ('wrist1', 'lowerArm', 'hand', 0, 1 / 3, 'lowerArm', 'hand'), ('wrist2', 'lowerArm', 'hand', 0, 2 / 3, 'lowerArm', 'hand'),
        ('armTwist', 'shoulder', 'upperArm', 1, .5, 'upperArm', 'lowerArm'), ('elbow', 'upperArm', 'lowerArm', .5, .5, 'lowerArm', 'hand'),
        ('legTwist', 'center:hips', 'upperLeg', 1, .5, 'upperLeg', 'lowerLeg'), ('seat', 'center:hips', 'upperLeg', 1 / 3, 1 / 3, 'upperLeg', 'lowerLeg'), ('knee', 'upperLeg', 'lowerLeg', .5, .5, 'lowerLeg', 'foot'))]
# Where each of those works: how far along those two joints, and how far round there, as a part of the way between them. Farther
# off it costs. Otherwise a thigh would want five or six joints, and where neighbours then lose different ones the skin has a notch.
REACH = dict(wrist1=(.36, .42), wrist2=(.74, .42), armTwist=(0, .6), elbow=(0, .35), legTwist=(0, .6), seat=(0, .45), knee=(0, .35))
PLACE = {'l_subtalar': 'l_talocrural', 'r_subtalar': 'r_talocrural'}   # an ankle sits where the foot starts to bend


def matrix(q):
    x, y, z, w = np.moveaxis(q, -1, 0)
    return np.stack([np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], -1), np.stack([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], -1), np.stack([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1)], -2)


def part(q, axis, bend, twist):
    """A part of a turn: so much of its bend, and so much of its twist about the axis."""
    if bend == twist:
        return Rotation.from_rotvec(q.as_rotvec() * bend)
    x = q.as_quat(canonical=True)
    own = np.r_[axis * (x[:3] @ axis), x[3]]
    own = Rotation.from_quat(own / np.linalg.norm(own))
    return Rotation.from_rotvec((q * own.inv()).as_rotvec() * bend) * Rotation.from_rotvec(own.as_rotvec() * twist)


def skinned(v, T, w):
    """Points under the given joints, in every pose."""
    return np.einsum('nb,pbij,nj->pni', w, T, np.c_[v, np.ones(len(v))])


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


# ---------- the real body ----------
class Human:
    """MHR in metres, with the changes of shape real bodies show when they bend."""

    def __init__(s, code, data):
        sys.path.insert(0, code)
        import torch
        from mhr import MHR
        s.torch = torch
        torch.set_num_threads(12)
        s.model = MHR.from_files(data, device='cpu', lod=3)
        rig, skin = np.load(f'{data}/rig.npz'), np.load(f'{data}/lod3.npz')
        s.joint = [str(x) for x in rig['joint_names']]
        s.at = {n: i for i, n in enumerate(s.joint)}
        s.parameter = {str(n): i for i, n in enumerate(rig['parameter_names'][:204])}
        s.parent, s.faces = rig['joint_parents'], s.model.faces.numpy()
        s.skin_joints, s.skin_weights = skin['skin_indices'], skin['skin_weights']
        s.build = np.zeros(45)
        s.build[:2] = -1.4, .4   # slim
        _, s.rest = s.raw({})
        s.knee = {}
        for side in 'lr':
            s.knee[side] = s.hinge(side)

    def raw(s, pose):
        p = np.zeros((1, 204), np.float32)
        for k, v in pose.items():
            p[0, s.parameter[k]] = v
        with s.torch.no_grad():
            v, k = s.model(s.torch.tensor(s.build[None], dtype=s.torch.float32), s.torch.tensor(p), None, apply_correctives=True)
        return v[0].numpy() / 100, k[0].numpy()

    def hinge(s, side):
        """How far the knee has to go back, and which part of each point hangs below it."""
        v, k = s.raw({})
        p = k[s.at[side + '_lowleg'], :3] / 100
        a, b, c = (v[s.faces[:, i]] for i in range(3))
        e1, e2, d = b - a, c - a, np.array([0, 0, 1.])
        q = np.cross(d, e2)
        det = (e1 * q).sum(1)
        ok = abs(det) > 1e-14
        inv = np.where(ok, 1 / np.where(ok, det, 1), 0)
        u = ((p - a) * q).sum(1) * inv
        r = np.cross(p - a, e1)
        w, x = (r @ d) * inv, (e2 * r).sum(1) * inv
        x = x[ok & (u >= 0) & (w >= 0) & (u + w <= 1)]
        back, front = -x[x < 0].max(), x[x > 0].min()
        below = np.zeros(len(s.parent), bool)
        for i in range(len(s.parent)):
            j = i
            while j >= 0 and j != s.at[side + '_lowleg']:
                j = s.parent[j]
            below[i] = j >= 0
        return np.array([0, 0, KNEE * (back + front) - back]), below, (s.skin_weights * below[s.skin_joints]).sum(1)

    def __call__(s, pose):
        """The body in a pose. With a hinge moved by d, all below it moves by (turn above - turn below) d."""
        v, k = s.raw(pose)
        k = k.copy()
        turn = lambda j: matrix(k[s.at[j], 3:7]) @ matrix(s.rest[s.at[j], 3:7]).T
        by, joints = np.zeros_like(v), np.zeros((len(k), 3))
        for side, (d, below, share) in s.knee.items():
            move = (turn(side + '_upleg') - turn(side + '_lowleg')) @ d
            by += share[:, None] * move
            joints[below] += move
        k[:, :3] += joints * 100
        for side, (d, _, _) in s.knee.items():
            k[s.at[side + '_lowleg'], :3] += turn(side + '_lowleg') @ d * 100
        return v + by, k


# ---------- the same body on the joints of a game ----------
class Puppet:
    def __init__(s, human, helpers, rest):
        s.h, s.helpers, s.names = human, helpers, list(BONES) + [x[0] for x in helpers]
        s.points, s.rest = human(rest)

    def place(s, bone):
        j = BONES[bone]
        return s.rest[s.h.at[PLACE.get(j, j)], :3] / 100

    def joints(s, k):
        """Where each joint takes a point of the resting body."""
        out, of = [], {}
        for n, j in BONES.items():
            i = s.h.at[j]
            r = matrix(k[i, 3:7]) @ matrix(s.rest[i, 3:7]).T
            t = k[i, :3] / 100 - r @ (s.rest[i, :3] / 100)
            of[n] = r, t
            out.append(np.c_[r, t])
        for _, up, low, bend, twist, a, b in s.helpers:
            (ru, tu), (rl, _) = of[up], of[low]
            c = s.rest[s.h.at[BONES[low]], :3] / 100
            along = s.place(b) - s.place(a)
            r = ru @ part(Rotation.from_matrix(ru.T @ rl), along / np.linalg.norm(along), bend, twist).as_matrix()
            out.append(np.c_[r, ru @ c + tu - r @ c])
        return np.stack(out)

    def may(s):
        """Which joints may move a point: those MHR uses near it, and the helpers between them."""
        main = {j: n for n, j in BONES.items()} | ALSO
        own = []
        for i in range(len(s.h.joint)):
            j = i
            while s.h.joint[j] not in main and s.h.parent[j] >= 0 and s.h.joint[j] != 'c_spine0':
                j = s.h.parent[j]
            own.append(main.get(s.h.joint[j], 'center:hips'))
        n, col = len(s.points), {b: i for i, b in enumerate(s.names)}
        amount = np.zeros((n, len(s.names)))
        for c in range(8):
            np.add.at(amount, (np.arange(n), [col[own[q]] for q in s.h.skin_joints[:, c]]), s.h.skin_weights[:, c])
        f = s.h.faces
        e = np.unique(np.sort(np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), 1), axis=0)
        beside = sparse.coo_matrix((np.ones(2 * len(e)), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 0]])), (n, n)).tocsr()

        def grow(has, rings):
            for _ in range(rings):
                has = has | ((beside @ has.astype(float)) > 0)
            return has
        out = grow(amount > .002, 4) & (grow(amount > .02, 3) | (amount > .002))
        for name, up, low, bend, *_ in s.helpers:
            out[:, col[name]] = (out[:, col[up]] | (bend == 1)) & (out[:, col[low]] | (bend == 0))
        return out

    def farther(s):
        """How much farther each point is from a bone than from its nearest one, over 2 cm."""
        tips = {'left:hand': 'l_middle1', 'right:hand': 'r_middle1', 'center:head': 'c_head_null'}
        away = np.zeros((len(s.points), len(s.names)))
        for i, n in enumerate(BONES):
            a = s.place(n)
            b = s.place(CHILD_OF[n]) if n in CHILD_OF else s.rest[s.h.at[tips[n]], :3] / 100 if n in tips else a + [0, 0, .06]
            d = b - a
            t = np.clip(((s.points - a) @ d) / max(d @ d, 1e-9), 0, 1)
            away[:, i] = np.linalg.norm(s.points - a - t[:, None] * d, axis=1)
        for n, up, low, bend, *_ in s.helpers:
            away[:, s.names.index(n)] = np.minimum(away[:, s.names.index(up)] if bend < 1 else np.inf, away[:, s.names.index(low)] if bend > 0 else np.inf)
        away = np.maximum(0, away - away.min(1, keepdims=True) - .02)
        if s.helpers is HELPERS:
            for n, *_, a, b in s.helpers:
                (at, reach), a, b = REACH[n.split(':')[1]], s.place(a), s.place(b)
                away[:, s.names.index(n)] += 4 * np.maximum(0, np.linalg.norm(s.points - a - (b - a) * at, axis=1) - reach * np.linalg.norm(b - a))
        return away

    def learn(s, V, T):
        """The best four joints for every point, and how much of each: least squares, none below zero, all together one."""
        far, may = FAR * len(V) * s.farther(), s.may()
        v = np.c_[s.points, np.ones(len(s.points))]
        W = np.zeros((len(v), T.shape[1]))
        one = 1e4 * len(V) * 1e-4   # how strictly they add up to one
        for i in range(len(v)):
            c = np.where(may[i])[0]
            if len(c) == 1:
                W[i, c] = 1
                continue
            x = np.einsum('pbij,j->pib', T[:, c], v[i])
            m = x.mean(2, keepdims=True)
            a, b = (x - m).reshape(-1, len(c)), (V[:, i] - m[:, :, 0]).reshape(-1)
            G, g = a.T @ a, a.T @ b

            def best(q):
                g2 = G[np.ix_(q, q)] + one * np.ones((len(q), len(q)))
                C = np.linalg.cholesky(g2 + np.eye(len(q)) * 1e-9 * np.trace(g2))
                return nnls(C.T, np.linalg.solve(C, g[q] + one - far[i, c[q]]))[0]
            four = np.argsort(-best(np.arange(len(c))))[:4]
            w = best(four)
            W[i, c[four]] = w / w.sum()
        # Left and right alike.
        v0 = s.h({})[0]
        other = cKDTree(v0).query(v0 * [-1, 1, 1])[1]
        swap = [s.names.index(n.replace('left', '#').replace('right', 'left').replace('#', 'right')) for n in s.names]
        W = (W + W[other][:, swap]) / 2
        np.put_along_axis(W, np.argsort(-W, 1)[:, 4:], 0, 1)
        return s.soles(W / W.sum(1, keepdims=True))

    def soles(s, W):
        """What one stands on goes with the foot and the toes alone, and toes do not pull at a heel. (MHR has several joints in a foot, this body has one.)"""
        W, v = W.copy(), s.points
        for side, sign in (('left', 1), ('right', -1)):
            foot, toes, leg = (s.names.index(f'{side}:{n}') for n in ('foot', 'toes', 'lowerLeg'))
            own = (W[:, foot] + W[:, toes] + W[:, leg]) * (np.sign(v[:, 0]) == sign) > .5
            for of, part in ((leg, 1 - smooth(.02, .06, v[:, 1])), (toes, smooth(.03, .055, s.place(f'{side}:toes')[2] - v[:, 2]))):
                move = W[:, of] * np.where(own, part, 0)
                W[:, of] -= move
                W[:, foot] += move
        return W


# ---------- poses ----------
def both(**angles):
    return {f'{s}_{a}': b for a, b in angles.items() for s in 'lr'}


def t_pose(h):
    """Arms straight out, palms down."""
    keys = ('uparm_ry', 'uparm_rz', 'uparm_twist', 'elbow_bend', 'lowarm_twist', 'wrist_ry', 'wrist_rz')
    arm = lambda s, x: {f'{s}_{k}': b for k, b in zip(keys, x)}
    i = h.at['l_lowarm']
    a, b = (matrix(h(p)[1][i, 3:7]) for p in ({}, {'l_elbow_bend': .3}))
    hinge = Rotation.from_matrix(a.T @ b).as_rotvec()
    hinge /= np.linalg.norm(hinge)
    unit = lambda q: q / np.linalg.norm(q)

    def miss(x):
        k = h(arm('l', x))[1]
        a, b, c, d, index, pinky = (k[h.at['l_' + n], :3] / 100 for n in ('uparm', 'lowarm', 'wrist', 'middle1', 'index1', 'pinky1'))
        return np.r_[unit(b - a) - [1, 0, 0], unit(c - b) - [1, 0, 0], unit(d - c) - [1, 0, 0], .6 * (unit(index - pinky) - [0, 0, 1]), .4 * (matrix(k[i, 3:7]) @ hinge - [0, 1, 0]), .03 * np.asarray(x)]
    x = least_squares(miss, [R(45), 0, 0, R(-40), 0, 0, 0], diff_step=.02, max_nfev=25).x
    return arm('l', x) | arm('r', x)


def random_poses(n, seed, turning=False):
    """Poses a body can take. With `turning` arms, hands and legs also turn about themselves as far as they go."""
    r = np.random.default_rng(seed)
    u = lambda a, b: R(r.uniform(a, b))
    out = []
    for _ in range(n):
        p = {}
        for s in 'lr':
            flex = r.uniform(-30, 125)
            p |= {f'{s}_upleg_rz': R(-flex), f'{s}_upleg_ry': -u(-20, 50), f'{s}_upleg_twist': u(-30, 30), f'{s}_knee_bend': u(0, 145), f'{s}_foot_bend': u(-28, 50), f'{s}_foot_lean0': u(-12, 12), f'{s}_ball_bend': u(-60, 20)}
            p |= {f'{s}_clavicle_ry': u(-6, 25), f'{s}_clavicle_rz': u(-16, 16), f'{s}_uparm_ry': u(-40, 95), f'{s}_uparm_rz': u(-45, 90), f'{s}_uparm_twist': u(-45, 45), f'{s}_elbow_bend': u(-38, 95), f'{s}_lowarm_twist': u(-55, 55), f'{s}_wrist_ry': u(-20, 20), f'{s}_wrist_rz': u(-45, 45)}
        for a, bend, lean, twist in ((1, (-12, 28), 11, 12), (2, (-12, 28), 11, 12), (3, (-8, 18), 8, 12)):
            p |= {f'spine{a}_rz_flexible': u(*bend), f'spine{a}_ry_flexible': u(-lean, lean), f'spine{a}_rx_flexible': u(-twist, twist)}
        p |= {'neck_bend': u(-22, 28), 'neck_lean': u(-18, 18), 'neck_twist': u(-28, 28), 'head_bend': u(-18, 22), 'head_lean': u(-10, 10), 'head_twist': u(-24, 24)}
        if turning:
            for s in 'lr':
                p |= {f'{s}_lowarm_twist': u(-126, 57), f'{s}_uparm_twist': u(-70, 80), f'{s}_upleg_twist': u(-45, 35), f'{s}_elbow_bend': u(-29, 112), f'{s}_knee_bend': u(0, 150)}
        out.append(p)
    return out


# In these the real shape is stored too, so that any weights can be compared with it.
TESTS = [
    ('Knees bent 130°', 'legs', both(knee_bend=R(130))),
    ('Legs forward 90°', 'legs', both(upleg_rz=-R(90), knee_bend=R(20))),
    ('Deep squat', 'legs', both(upleg_rz=-R(112), upleg_ry=-R(12), knee_bend=R(135), foot_bend=-R(23)) | {'spine1_rz_flexible': R(12)}),
    ('Legs apart 45°', 'legs', both(upleg_ry=-R(45))),
    ('Feet pointed 45°', 'feet', both(foot_bend=R(45))),
    ('Feet pulled up 25°', 'feet', both(foot_bend=-R(25))),
    ('On the toes', 'feet', both(foot_bend=R(35), ball_bend=-R(55))),
    ('Legs turned 30°', 'legs', both(upleg_twist=R(30))),
    ('Arms down', 'arms', both(uparm_ry=-R(38), uparm_rz=0)),
    ('Arms up', 'arms', both(uparm_ry=R(95), uparm_rz=R(40), clavicle_ry=R(22))),
    ('Elbows bent 120°', 'arms', both(elbow_bend=R(87))),
    ('Bent forward', 'trunk', {'spine1_rz_flexible': R(26), 'spine2_rz_flexible': R(26), 'spine3_rz_flexible': R(15), 'neck_bend': R(20)}),
    ('Hands turned 120°', 'forearms', both(lowarm_twist=-R(120))),
    ('Arms turned 70°', 'arms', both(uparm_twist=R(78))),
    ('Turned and leaning', 'trunk', {'spine1_rx_flexible': R(12), 'spine2_rx_flexible': R(12), 'spine3_rx_flexible': R(12), 'spine1_ry_flexible': R(9), 'spine2_ry_flexible': R(9), 'neck_twist': R(25)}),
]


# ---------- the file ----------
def quarter(W):
    """Four joints for each point, and amounts that add up to 255."""
    o = np.argsort(-W, 1, kind='stable')[:, :4]
    w = np.take_along_axis(W, o, 1)
    w = w / w.sum(1, keepdims=True)
    w[w < .004] = 0
    w /= w.sum(1, keepdims=True)
    i = np.floor(w * 255).astype(int)
    r = w * 255 - i
    for a in range(len(i)):
        for _ in range(255 - i[a].sum()):
            b = r[a].argmax()
            i[a, b] += 1
            r[a, b] -= 1
    return np.where(i > 0, o, 0), i


def main(code, data, file):
    h = Human(code, data)
    rest = {'T': t_pose(h), 'A': {}}
    sets, puppets = {}, {}
    # Without helpers a forearm that turns has to fold whatever the weights are, so those sets learn from small twists.
    for turning, kinds in ((False, (('half', HALVES), ('plain', []))), (True, (('full', HELPERS),))):
        bent, unseen = [h(p) for p in random_poses(400, 5, turning)], [h(p) for p in random_poses(60, 77, True)]
        V, U = (np.stack([v for v, _ in x]) for x in (bent, unseen))
        for stance in 'TA':
            for kind, helpers in kinds:
                p = puppets[stance + kind] = Puppet(h, helpers, rest[stance])
                W = sets[stance + kind] = p.learn(V, np.stack([p.joints(k) for _, k in bent]))
                off = np.linalg.norm(skinned(p.points, np.stack([p.joints(k) for _, k in unseen]), W) - U, axis=2) * 1000
                print(f'{stance}-pose, {kind}: {off.mean():.1f} mm off on average in 60 poses it has not seen, {np.percentile(off, 95):.0f} at the worst twentieth')
    T = puppets['Thalf']
    shape = {s: np.round(puppets[s + 'half'].points * POINTS_PER_METRE) for s in 'TA'}
    frames = lambda k: [[*np.round(k[h.at[j], 3:7], 5).tolist(), *np.round(k[h.at[j], :3] / 100, 5).tolist()] for j in BONES.values()]
    o, i = quarter(sets['Thalf'])
    W = np.zeros_like(sets['Thalf'])
    np.add.at(W, (np.repeat(np.arange(len(W)), 4), o.ravel()), i.ravel() / 255)
    # Of the real shapes only the difference to the learned weights is stored: small numbers, small file.
    tests, left = [], b''
    for name, part, pose in TESTS:
        v, k = h(rest['T'] | pose)
        left += np.round((v - skinned(shape['T'] / POINTS_PER_METRE, T.joints(k)[None], W)[0]) * TEST_UNITS).astype('<i2').tobytes()
        tests.append(dict(name=name, part=part, pose=frames(k)))
    slot = list(BONES).index
    spots = lambda names, k: [np.round(k[h.at[PLACE.get(j, j)], :3] / 100, 4).tolist() for j in names]
    head = json.dumps(dict(
        format='neko-body', version=1,
        about='A human body, and skin weights learned from how the Momentum Human Rig (MHR, Meta Platforms, Apache License 2.0) changes shape. Changed from the original: a slim build, simplified joints, knee hinges moved back, new weights. See LICENSE-MHR.txt.',
        points=len(W), faces=len(h.faces), unit=1 / POINTS_PER_METRE, slots=list(BONES), **{key: [[slot(a), slot(b), round(bend, 6), round(twist, 6), slot(c), slot(d)] for _, a, b, bend, twist, c, d in x] for key, x in (('halves', HALVES), ('helpers', HELPERS))},
        joints={s: spots(BONES.values(), puppets[s + 'half'].rest) for s in 'TA'}, tips={s: spots(('l_middle1', 'r_middle1', 'c_head_null'), puppets[s + 'half'].rest) for s in 'TA'},
        rest={s: frames(puppets[s + 'half'].rest) for s in 'TA'}, sets=list(sets), tests=tests, testUnit=1 / TEST_UNITS), separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    out = b'NEKB' + struct.pack('<I', len(head)) + head + b''.join(shape[s].astype('<i2').tobytes() for s in 'TA') + h.faces.astype('<u2').tobytes()
    for W in sets.values():
        o, i = quarter(W)
        out += o.astype('u1').tobytes() + i.astype('u1').tobytes()
    out += left
    open(file, 'wb').write(out)
    print(f'{file}: {len(out)} bytes, {len(zlib.compress(out, 9))} zipped')


main(*sys.argv[1:])
