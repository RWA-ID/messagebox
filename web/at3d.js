// The 3D @ on the home page's "One agent. One address." section, after the .asi hero brain
// (asi-names/web/lib/brain.ts): a beveled yellow @ that turns as the section scrolls past
// and leans toward the pointer. home.js loads this bundle (public/at3d.js) only on wide screens
// with WebGL; until it mounts, and everywhere else, the flat CSS @ stays.
import * as THREE from "three";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import glyph from "./at-glyph.json"; // only the @ of Helvetiker Bold (MgOpen licence), from three's examples

function mount(host) {
  const canvas = host.querySelector("canvas.at3d");
  if (!canvas) return;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    return; // no WebGL: keep the flat @
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.01, 50);

  // Cobalt light set, as on the brain: a cool sky, a white key, a warm rim and a blue kicker.
  scene.add(new THREE.HemisphereLight(0xffffff, 0x2a3a9e, 1.1));
  const key = new THREE.DirectionalLight(0xffffff, 2.0); key.position.set(4, 6, 6); scene.add(key);
  const fill = new THREE.DirectionalLight(0xfff4e0, 0.5); fill.position.set(-6, 2, 3); scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 2.2); rim.position.set(-4, 3, -5); scene.add(rim);
  const cool = new THREE.DirectionalLight(0x3c6bff, 1.6); cool.position.set(5, -3, -2); scene.add(cool);
  const cursorLight = new THREE.PointLight(0xffffff, 0, 4, 1.6); scene.add(cursorLight);

  const font = new FontLoader().parse(glyph);
  const geo = new TextGeometry("@", { font, size: 1, depth: 0.32, curveSegments: 28, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.035, bevelSegments: 6 });
  geo.computeBoundingBox();
  geo.center();
  // Brand yellow #ffe14d; a little of it as emissive keeps the shadowed sides yellow, not olive.
  const face = new THREE.MeshPhysicalMaterial({ color: 0xffe14d, emissive: 0xffc81a, emissiveIntensity: 0.18, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.1 });
  const at = new THREE.Mesh(geo, face);
  const pivot = new THREE.Group(); pivot.add(at); scene.add(pivot);

  const size = new THREE.Vector3(); geo.boundingBox.getSize(size);
  const radius = Math.hypot(size.x, size.y) / 2;
  camera.position.set(0, 0, (radius / Math.tan((camera.fov * Math.PI) / 360)) * 0.78);
  camera.lookAt(0, 0, 0);

  const fit = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(fit); ro.observe(host); fit();

  // Scroll: -1 as the section enters from below, 0 centered, +1 as it leaves at the top.
  const scrollPos = () => {
    const r = host.getBoundingClientRect(), vh = innerHeight || 1;
    return Math.max(-1, Math.min(1, ((r.top + r.height / 2) - vh / 2) / (vh / 2 + r.height / 2)) * -1);
  };
  // Pointer, relative to the @'s box; strongest near it.
  const target = { x: 0, y: 0, near: 0 }, cur = { x: 0, y: 0, near: 0, s: scrollPos() };
  const clamp = (v) => Math.max(-1.4, Math.min(1.4, v));
  const onMove = (e) => {
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = ((e.clientY - r.top) / r.height) * 2 - 1;
    target.x = clamp(nx); target.y = clamp(ny);
    target.near = Math.max(0, 1 - Math.hypot(nx, ny) / 1.1);
  };
  const onLeave = () => { target.x = 0; target.y = 0; target.near = 0; };
  addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("pointerleave", onLeave);

  let visible = true;
  const io = new IntersectionObserver(([e]) => { visible = !!e && e.isIntersecting; }); io.observe(host);

  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new THREE.Vector3();
  const lightSphere = new THREE.Sphere(new THREE.Vector3(), radius * 0.9);
  const t0 = performance.now();
  let shown = false;
  const frame = () => {
    requestAnimationFrame(frame);
    if (!visible || document.hidden) return;
    const t = (performance.now() - t0) / 1000, k = reduce ? 1 : 0.07;
    cur.x += (target.x - cur.x) * k; cur.y += (target.y - cur.y) * k;
    cur.near += (target.near - cur.near) * (reduce ? 1 : 0.08);
    cur.s += (scrollPos() - cur.s) * (reduce ? 1 : 0.12);
    const idle = reduce ? 0 : Math.sin(t * 0.6) * 0.08;
    const s = reduce ? 0 : cur.s;
    pivot.rotation.y = -0.32 + s * 0.85 + idle + cur.x * 0.35;
    pivot.rotation.x = -s * 0.18 + cur.y * 0.22;
    pivot.rotation.z = -s * 0.05 - cur.x * 0.04;
    pivot.position.y = (reduce ? 0 : Math.sin(t * 1.2) * radius * 0.02) - cur.y * radius * 0.03;
    ndc.set(cur.x, -cur.y); ray.setFromCamera(ndc, camera);
    if (ray.ray.intersectSphere(lightSphere, hit)) cursorLight.position.copy(hit).multiplyScalar(1.3);
    cursorLight.intensity = cur.near * 6;
    renderer.render(scene, camera);
    if (!shown) { shown = true; host.classList.add("is-3d"); }
  };
  requestAnimationFrame(frame);
}

document.querySelectorAll(".orbit-wrap").forEach(mount);
