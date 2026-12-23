// The messagebox: a cobalt 3D box with the raised yellow @, plus the envelope that flies into it.
// World units are CSS pixels on the z=0 plane, so the scene lines up with the page around it.
import * as THREE from "three";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import glyph from "./at-glyph.json";

const cl = (v) => Math.max(0, Math.min(1, v));
const seg = (t, a, b) => cl((t - a) / (b - a));
const io = (v) => (v < .5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);
const back = (v) => 1 + 2.7 * Math.pow(v - 1, 3) + 1.7 * Math.pow(v - 1, 2);
const mix = (a, b, k) => a + (b - a) * k;

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(18, 1, 100, 40000);
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromScene(new RoomEnvironment(), .04).texture;
  scene.environmentIntensity = .35;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x2a3a9e, .9));
  const key = new THREE.DirectionalLight(0xffffff, 2.1); key.position.set(-3, 7, 6); scene.add(key);
  const fill = new THREE.DirectionalLight(0xfff4e0, .5); fill.position.set(6, 2, 4); scene.add(fill);

  const mat = (color, o) => new THREE.MeshPhysicalMaterial(Object.assign({ color, roughness: .34, metalness: 0, clearcoat: .8, clearcoatRoughness: .18 }, o));
  const cobalt = new THREE.Color(0x1f3bff), navy = new THREE.Color(0x0b1340), black = new THREE.Color(0);
  const shell = mat(0x1f3bff, { emissive: 0x1f3bff, emissiveIntensity: .22, transparent: true });
  const inner = mat(0x0b1340, { clearcoat: 0, roughness: .8, transparent: true });
  const yellow = mat(0xffe14d, { emissive: 0xffc81a, emissiveIntensity: .2, transparent: true });

  // Box, one unit wide, open at the top. The lid is hinged on the back edge.
  const box = new THREE.Group(); scene.add(box);
  const T = .06;
  const panel = (w, h, d, x, y, z, m, parent) => {
    const p = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 4, Math.min(w, h, d) * .42), m || shell);
    p.position.set(x, y, z); (parent || box).add(p); return p;
  };
  const half = .5 - T / 2;
  panel(1, 1, T, 0, 0, half); panel(1, 1, T, 0, 0, -half);
  panel(T, 1, 1, half, 0, 0); panel(T, 1, 1, -half, 0, 0); panel(1, T, 1, 0, -half, 0);
  for (const [x, z, r] of [[0, half - T * .55, Math.PI], [0, -half + T * .55, 0], [half - T * .55, 0, -Math.PI / 2], [-half + T * .55, 0, Math.PI / 2]]) {
    const l = new THREE.Mesh(new THREE.PlaneGeometry(.9, .94), inner); l.position.set(x, -.02, z); l.rotation.y = r; box.add(l);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(.92, .92), inner); floor.rotation.x = -Math.PI / 2; floor.position.y = -.43; box.add(floor);
  const lid = new THREE.Group(); lid.position.set(0, .5, -.5); box.add(lid);
  panel(1.07, .1, 1.07, 0, .05, .5, shell, lid);

  // The @ is its own object, so it keeps its shape while the box flattens into the shell.
  const g = new TextGeometry("@", { font: new FontLoader().parse(glyph), size: 1, depth: .22, curveSegments: 24, bevelEnabled: true, bevelThickness: .045, bevelSize: .03, bevelSegments: 5 });
  g.center(); g.computeBoundingBox(); const gw = g.boundingBox.max.x * 2; g.scale(1 / gw, 1 / gw, 1 / gw);
  const at = new THREE.Mesh(g, yellow); scene.add(at);

  // Envelope, one unit wide.
  const env = new THREE.Group(); scene.add(env);
  const EH = .68, paper = mat(0xffe14d, { emissive: 0xffd21f, emissiveIntensity: .25, clearcoat: .2, roughness: .6, side: THREE.DoubleSide }), fold = mat(0xf5c400, { emissive: 0xf5c400, emissiveIntensity: .2, clearcoat: .2, roughness: .6, side: THREE.DoubleSide });
  env.add(new THREE.Mesh(new RoundedBoxGeometry(1, EH, .035, 3, .015), paper));
  const tri = (pts, d, z, m) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); const q = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false }), m); q.position.z = z; env.add(q); };
  tri([[-.49, -EH / 2 + .01], [.49, -EH / 2 + .01], [0, .02]], .008, .018, paper);
  tri([[-.49, EH / 2 - .01], [.49, EH / 2 - .01], [0, -.08]], .014, .026, fold);
  const seal = new THREE.Mesh(new THREE.CylinderGeometry(.085, .085, .02, 40), mat(0x1f3bff, { emissive: 0x1f3bff, emissiveIntensity: .2 })); seal.rotation.x = Math.PI / 2; seal.position.set(0, -.06, .05); env.add(seal);

  const sc = document.createElement("canvas"); sc.width = sc.height = 128;
  const c2 = sc.getContext("2d"), gr = c2.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, "rgba(11,19,64,.55)"); gr.addColorStop(.45, "rgba(11,19,64,.22)"); gr.addColorStop(1, "rgba(11,19,64,0)");
  c2.fillStyle = gr; c2.fillRect(0, 0, 128, 128);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(sc), transparent: true, depthWrite: false })); scene.add(shadow);

  let W = 0, H = 0;
  const resize = (w, h) => {
    if (w !== W || h !== H) { W = w; H = h; renderer.setSize(w, h, false); }
  };
  // Stand in front of the box and shift the lens, so it never leans although it sits off center.
  const aim = (x, y) => {
    cam.aspect = W / H; cam.position.set(x, y, H / 2 / Math.tan(cam.fov * Math.PI / 360)); cam.updateProjectionMatrix();
    cam.projectionMatrix.elements[8] -= x / (W / 2); cam.projectionMatrix.elements[9] -= y / (H / 2); cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  };
  const X = (x) => x - W / 2, Y = (y) => H / 2 - y;
  const tilt = new THREE.Euler(.42, .5, 0), qBox = new THREE.Quaternion(), qA = new THREE.Quaternion(), qB = new THREE.Quaternion(), v = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), m3 = new THREE.Vector3();
  const TWO = Math.PI * 2;

  // s: {w,h, from:{x,y}, slot:{x,y,w,h}, fly 0..1, morph 0..1, land 0..1, time, px, py, still}
  function draw(s) {
    resize(s.w, s.h);
    const S = Math.min(s.slot.w * .56, s.slot.h * .6), cx = X(s.slot.x + s.slot.w / 2), cy = Y(s.slot.y + s.slot.h / 2) - S * .1;
    aim(cx, Y(s.slot.y + s.slot.h / 2));
    const k = io(s.morph), live = s.still ? 0 : 1 - k;
    const bob = Math.sin(s.time * 1.5) * S * .018 * live, hop = Math.sin(seg(s.land, 0, 1) * Math.PI) * live;
    // turn once while flattening into the front of the shell
    box.rotation.set(tilt.x * (1 - k) + s.py * .12 * live, mix(-tilt.y + s.px * .2 * live, TWO, k), Math.sin(s.land * TWO * 2) * .05 * (1 - s.land) * live);
    box.position.set(cx, mix(cy + bob + hop * S * .12, Y(s.slot.y + s.slot.h / 2), k), 0);
    const dep = mix(S, 12, k), sq = 1 - Math.sin(cl(s.land * 2) * Math.PI) * .1 * live;
    box.scale.set(mix(S / Math.sqrt(sq), s.slot.w, k), mix(S * sq, s.slot.h, k), dep);
    const dark = seg(k, .3, .92); shell.color.copy(cobalt).lerp(black, dark); shell.emissive.copy(cobalt).lerp(navy, dark); shell.emissiveIntensity = mix(.22, 1, dark); shell.clearcoat = .8 * (1 - dark); shell.envMapIntensity = 1 - dark; shell.specularIntensity = 1 - dark;
    const open = io(seg(s.fly, .12, .42)) * (1 - io(seg(s.fly, .9, 1)));
    lid.rotation.x = -open * 1.95; lid.scale.y = Math.max(.01, 1 - seg(k, .15, .55)); lid.visible = k < .55;
    box.updateMatrixWorld();
    // @ on the front face, travelling to the shell's title bar
    qBox.setFromEuler(box.rotation); at.quaternion.copy(qBox);
    const tx = -s.slot.w / 2 + 25, ty = s.slot.h / 2 - 22;
    v.set(mix(0, tx, k), mix(-S * .01, ty, k), dep / 2 + mix(S * .05, 3, k)).applyQuaternion(qBox).add(box.position);
    at.position.copy(v); at.scale.setScalar(mix(S * .66, 20, k));
    const fade = 1 - seg(s.morph, .93, 1);
    shell.opacity = inner.opacity = yellow.opacity = fade; box.visible = at.visible = fade > 0;
    shadow.position.set(cx, cy - S * .72, -S * .3); shadow.scale.set(S * 1.9, S * .42, 1); shadow.material.opacity = (1 - seg(k, 0, .6)) * (1 - hop * .4);
    // envelope: up out of the phone, over, and down into the box
    const f = s.fly; env.visible = f > .001 && f < .93;
    if (env.visible) {
      const rise = seg(f, 0, .2), arc = io(seg(f, .14, .66)), drop = Math.pow(seg(f, .66, .92), 1.7);
      a.set(X(s.from.x), Y(s.from.y), 5);
      b.set(0, 1.08, 0).applyMatrix4(box.matrixWorld);
      const stacked = s.slot.y > s.from.y + 60;
      m3.set(stacked ? a.x - S * .2 : mix(a.x, b.x, .45), Math.max(a.y, b.y) + (stacked ? -S * .1 : S * .75), S * .9);
      const u = 1 - arc;
      env.position.set(u * u * a.x + 2 * u * arc * m3.x + arc * arc * b.x, u * u * a.y + 2 * u * arc * m3.y + arc * arc * b.y, u * u * a.z + 2 * u * arc * m3.z + arc * arc * b.z);
      if (drop > 0) { v.set(0, mix(1.08, -.05, drop), 0).applyMatrix4(box.matrixWorld); env.position.copy(v); }
      env.scale.setScalar(S * mix(.12, .74, cl(back(rise))));
      qA.setFromEuler(new THREE.Euler(-.25, .35 + arc * TWO * 0, -.16)); qB.copy(qBox);
      env.quaternion.copy(qA).slerp(qB, io(seg(f, .3, .66)));
      env.rotateZ(Math.sin(arc * Math.PI) * -.22);
    }
    renderer.render(scene, cam);
  }
  return { draw, dispose() { renderer.dispose(); pm.dispose(); } };
}
