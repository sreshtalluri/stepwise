// Side to side. Original choreography, measured in counts, metres and radians.
// The film and animated model use exactly the same articulated motion.
import * as T from "three";

export const COUNT = 0.6, COUNTS = 24, FPS = 30;
export const FRAMES = Math.round(COUNTS * COUNT * FPS);
export const WIDTH = 768, HEIGHT = 960, EYE = 1.015, DISTANCE = 4.5, SPAN = 2.49;
export const V = (...p) => new T.Vector3(...p);
const Q = () => new T.Quaternion();
const world = (bone) => bone.getWorldPosition(V());
const axes = (bone) => bone.getWorldQuaternion(Q());
const tau = Math.PI * 2;
const mix = T.MathUtils.lerp;
const sat = (x) => T.MathUtils.clamp(x, 0, 1);
const smooth = (x) => sat(x)**2 * (3 - 2 * sat(x));

// x outwards from the shoulder, y upwards, z forwards, elbow pole and wrist flick.
const reach = [.32, .40, .13, .5, -.35, .14];
const drop = [.23, -.445, .075, .75, -.5, -.18];
const fold = [-.31, -.095, .245, 1, -1, -.3];
const pocket = [.005, -.345, .16, 1, -.25, .15];
const punch = [-.23, .025, .424, .4, -.45, -.05];
const open = [.49, .105, .12, .3, -1, .24];
const pull = [.14, .145, .206, 1, -1, .1];
const sweep = [-.135, -.315, .23, 1, -.9, -.12];
const high = [.18, .46, .13, 1, -.12, .2];
const half = [.37, -.25, .2, .55, -.7, -.34];

// Each entry holds a pose on the beat. The near foot can tap or rise freely
// while the support ankle stays at its anchor. x,y,z refer to the ankle joint.
const side = [.339, .098, 0], tap = [.148, .098, .04];
const knee = [.21, .385, .32], heel = [.22, .12, .335];
const reverse = ([x,y,z]) => [-x,y,z];
function pair(a,b) {
  return [a,b,...[a,b].map(([x,bend,turn,tilt,l,r,la,ra]) =>
    [-x,bend,-turn,-tilt,reverse(r),reverse(l),ra,la])];
}
const keys = [
  ...pair([.068,.871,.20,.13,side,reverse(side),reach,drop],
          [.25,.939,-.23,-.13,side,tap,pocket,fold]),
  ...pair([.06,.86,-.31,-.16,side,reverse(side),punch,half],
          [.235,.929,.18,.14,side,tap,pull,pocket]),
  ...pair([.075,.86,.13,.02,side,reverse(side),open,open],
          [.25,.94,-.21,-.13,side,reverse(knee),sweep,pull]),
  ...pair([-.06,.878,.28,.075,side,reverse(side),pull,pull],
          [-.235,.913,-.21,-.1,heel,reverse(side),half,punch]),
  ...pair([.068,.871,.20,.13,side,reverse(side),reach,drop],
          [.25,.939,-.23,-.13,side,tap,pocket,fold]),
  ...pair([.075,.857,.19,.085,side,reverse(side),high,open],
          [.255,.93,-.21,-.125,side,reverse(knee),sweep,pull]),
];
const pose = i => keys[(i + keys.length) % keys.length];

// A periodic cardinal spline gives weight transfer a continuous velocity. Foot
// interpolation below is deliberately different to avoid sliding on contact.
function groove(i,t,d) {
  const [a,b,c,e] = [-1,0,1,2].map(n => pose(i+n)[d]);
  return b + .5*t*(c-a + t*(2*a-5*b+4*c-e + t*(3*(b-c)+e-a)));
}
function foot(i,t,k) {
  const a = V(...pose(i)[k]), b = V(...pose(i+1)[k]);
  const u = smooth((t-.08)/.86);
  const lift = Math.sin(Math.PI*u) * Math.min(1, a.distanceTo(b)*4);
  const ankle = a.lerp(b,u);
  ankle.y += lift * .099;
  ankle.z += lift * .054;
  return ankle;
}
function aim(node, child, direction) {
  const axis = child.position.clone().normalize();
  node.quaternion.setFromUnitVectors(axis, direction.normalize().applyQuaternion(axes(node.parent).invert()));
}
function limb(a, b, c, target, pole) {
  const A = b.position.length(), B = c.position.length();
  const delta = target.clone().sub(world(a));
  const d = T.MathUtils.clamp(delta.length(), Math.abs(A-B)+.002, (A+B)-.001);
  const axis = delta.normalize();
  const u = (d*d+A*A-B*B)/(2*d);
  const mid = axis.clone().multiplyScalar(u)
    .addScaledVector(pole.addScaledVector(axis,-pole.dot(axis)).normalize(), Math.sqrt(Math.max(0,A*A-u*u)));
  aim(a, b, mid.clone());
  aim(b, c, axis.multiplyScalar(d).sub(mid));
}
export function rig(joints) {
  const group = new T.Group();
  const names = {};
  const bones = joints.map(def => {
    const bone = new T.Bone();
    bone.name = def.glb_node_name;
    if (/_knee|_ankle/.test(def.name)) def.rest_translation = [0,-.442,0];
    bone.position.fromArray(def.rest_translation);
    names[def.name] = bone;
    return bone;
  });
  for (const j of joints) (bones[j.parent_index] ?? group).add(bones[j.index]);
  group.updateMatrixWorld();
  return {bones, group, names};
}

export function move({names: n, group}, count) {
  const i = Math.floor(count), t = count-i;
  const body = k => groove(i,t,k);
  const left = foot(i,t,4), right = foot(i,t,5);
  const yaw = body(2), lean = body(3);
  const dip = Math.sin(tau*(count-.04)), follow = Math.sin(tau*(count-.16));
  const root = n.pelvis;
  root.rotation.set(.036, yaw*.42, -.058*Math.cos(Math.PI*(count-.22)*.5), "YXZ");
  root.position.set(body(0), body(1)+.035*(1-Math.cos(tau*(count-.08))), -.042+.022*dip);
  // Stay within both legs' reach including on the longest passing steps.
  for (const [hip,end] of [[n.left_hip,left],[n.right_hip,right]]) {
    const start = world(hip);
    const dy = Math.sqrt(Math.max(.05,.879**2 - (start.x-end.x)**2 - (start.z-end.z)**2));
    root.position.y -= Math.max(0,start.y - end.y - dy);
  }
  n.spine1.rotation.set(.043-.042*dip, yaw*.23, lean*.54-root.rotation.z);
  n.spine2.rotation.set(-.036, yaw*.25, lean*.32);
  n.spine3.rotation.set(.035-.062*follow, yaw*.1, lean*.14);
  n.neck.rotation.set(-.052, -yaw*.37, -.38*lean);
  n.head.rotation.set(.02+.052*follow, -.035*Math.cos(Math.PI*count), -.025*follow);
  for (const [s,key,ankle,arm] of [[1,"left_",left,6],[-1,"right_",right,7]]) {
    const j = k => n[key+k];
    limb(j("hip"),j("knee"),j("ankle"),ankle,V(s*.42,.2,1));
    const pitch = sat((ankle.y-.115)*4)*.56 - sat((ankle.z-.26)*14)*sat((.145-ankle.y)*40)*.21;
    j("ankle").quaternion.copy(axes(j("knee")).invert()).multiply(Q().setFromEuler(new T.Euler(pitch,.18*s,0,"YXZ")));
    const ac = count+.04, ai = Math.floor(ac), at = ac-ai;
    const [x,y,z,px,py,flick] = pose(ai)[arm].map((v,k) => mix(v,pose(ai+1)[arm][k],smooth(at)));
    j("collar").rotation.z = s * (.34*y + .052*follow);
    const wrist = V(s*x,y-.075*Math.sin(Math.PI*at)**2,z+.068*Math.sin(Math.PI*at)**2)
      .applyQuaternion(axes(n.spine3)).add(world(j("shoulder")));
    limb(j("shoulder"),j("elbow"),j("wrist"),wrist,V(s*px,py,-.62));
    j("wrist").rotation.set(s*.26, .05*dip, s*(flick-.125*dip));
  }
  group.updateMatrixWorld();
}
