// The remote control demo on the home page: the phone types an order and sends it, the envelope flies into
// the 3D box, and the box flattens into the agent's shell. All of it is a scripted example: nothing is sent
// and nothing runs. The page's HTML already shows the finished state, for when this file doesn't load.
import { createScene } from "./messagebox-scene.js";

const CHECKS = [
  [">", "order from you@gmail.com"],
  ["ok", "allowed sender"],
  ["ok", "DMARC and DKIM verified"],
  ["ok", "secret command address"],
];
const ORDERS = [ // in the order of the buttons
  { subject: "Ship the site", body: "Deploy the new landing page, then check that it is live.",
    run: [["$", "git pull origin main"], ["$", "npm run build"], ["$", "npx wrangler deploy"], ["$", "curl -I https://yoursite.com"], ["", "HTTP/2 200"]], done: "The new page is live." },
  { subject: "Site is slow", body: "The API feels slow. Restart it and tell me if it is healthy again.",
    run: [["$", 'ssh api "systemctl restart api"'], ["$", "systemctl is-active api"], ["", "active"], ["$", "curl https://api.yoursite.com/health"], ["", '{"status":"ok"}']], done: "The API is healthy again." },
  { subject: "Backup before I travel", body: "Back up the database and put a copy in cold storage.",
    run: [["$", "pg_dump app > backup.sql"], ["$", "gzip backup.sql"], ["$", "aws s3 cp backup.sql.gz s3://cold/"], ["", "upload: backup.sql.gz"], ["$", "aws s3 ls s3://cold/"]], done: "The backup is stored." },
];
// Seconds, except CPS (characters typed per second).
const START = 0.7, CPS = 26, FLY = 2.3, LAND = 0.55, MORPH = 1.25, STEP = 0.48, HOLD = 4, CLOSE = 0.9;
const seg = (t, a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)));

function mount(root) {
  const $ = (s) => root.querySelector(s);
  const stage = $(".rc-stage"), slot = $(".rc-slot"), shell = $(".rc-shell"), send = $(".rc-send"), play = $(".rc-play");
  const chips = [...root.querySelectorAll(".rc-orders button")], bars = [...root.querySelectorAll(".rc-bar div")];
  let scene = null;
  try { scene = createScene($(".rc-canvas")); } catch { /* no WebGL: the finished shell stays */ }

  const mq = matchMedia("(prefers-reduced-motion: reduce)");
  let order = 0, t = 0, playing = true, visible = false, clock = 0, last = 0, raf = 0, shown = "";
  const pointer = { x: 0, y: 0, toX: 0, toY: 0 };
  const still = () => mq.matches || !scene; // nothing moves by itself

  /** When each part of the current order starts. */
  const marks = () => {
    const o = ORDERS[order], total = CHECKS.length + o.run.length + 1;
    const typed = START + o.body.length / CPS, press = typed + 0.5, fly = press + 0.25, land = fly + FLY, morph = land + LAND, run = morph + MORPH, end = run + total * STEP, close = end + HOLD;
    return { typed, press, fly, land, morph, run, end, close, stop: close + CLOSE + 0.5, total };
  };

  /** The words on the page, touched only when they change. */
  function sync() {
    const m = marks(), o = ORDERS[order];
    const n = t >= m.typed ? o.body.length : Math.max(0, Math.floor((t - START) * CPS));
    const lines = t < m.run ? 0 : Math.min(m.total, 1 + Math.floor((t - m.run) / STEP));
    const key = [order, n, lines, t >= m.press, t >= m.fly, playing, still()].join();
    if (key === shown) return;
    shown = key;
    chips.forEach((c, i) => c.setAttribute("aria-pressed", String(i === order)));
    play.textContent = still() ? "Next step" : playing ? "Pause" : "Play";
    play.hidden = !scene; // without the box there is only the finished step
    $(".rc-subject").textContent = o.subject;
    $(".rc-typed").textContent = o.body.slice(0, n);
    $(".rc-caret").hidden = t >= m.fly;
    send.textContent = t >= m.fly ? "Sent" : "Send";
    send.classList.toggle("pressed", t >= m.press);
    $(".rc-status").textContent = lines === m.total ? "done" : "running";
    const all = [...CHECKS, ...o.run, ["ok", o.done]];
    $(".rc-lines").replaceChildren(...all.slice(0, lines).map(([mark, text], i) => {
      const row = document.createElement("div"), a = document.createElement("span"), b = document.createElement("span");
      row.className = `rc-line${mark === "ok" ? " ok" : mark === "$" ? " cmd" : ""}${i === all.length - 1 ? " last" : ""}`;
      a.textContent = mark; b.textContent = text; row.append(a, b);
      return row;
    }));
  }

  /** The box, the envelope, the shell's fade and the three progress bars. */
  function paint() {
    const m = marks(), checked = m.run + CHECKS.length * STEP;
    const morph = Math.min(seg(t, m.morph, m.run), 1 - seg(t, m.close, m.close + CLOSE));
    [[0, m.fly], [m.fly, checked], [checked, m.end]].forEach(([a, b], i) => { bars[i].style.transform = `scaleX(${seg(t, a, b)})`; });
    if (!scene) return;
    const shellOn = seg(morph, 0.86, 0.95);
    shell.style.opacity = shellOn; shell.style.visibility = shellOn ? "visible" : "hidden";
    const S = stage.getBoundingClientRect(), sl = slot.getBoundingClientRect(), se = send.getBoundingClientRect();
    // The canvas reaches 20px past the stage at the sides and 220px above it (see .rc-canvas).
    scene.draw({
      w: S.width + 40, h: S.height + 280,
      slot: { x: sl.left - S.left + 20, y: sl.top - S.top + 220, w: sl.width, h: sl.height },
      from: { x: se.left - S.left + se.width / 2 + 20, y: se.top - S.top + se.height / 2 + 220 },
      fly: seg(t, m.fly, m.land), land: seg(t, m.land, m.morph), morph, time: clock, px: pointer.x, py: pointer.y, still: mq.matches,
    });
  }

  function kick() {
    if (raf || !playing || !visible || still()) return;
    last = performance.now(); raf = requestAnimationFrame(frame);
  }
  function frame(now) {
    raf = 0;
    if (!playing || !visible || still()) return;
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
    clock += dt; t += dt;
    pointer.x += (pointer.toX - pointer.x) * 0.08; pointer.y += (pointer.toY - pointer.y) * 0.08;
    if (t > marks().stop) { order = (order + 1) % ORDERS.length; t = 0; }
    sync(); paint();
    raf = requestAnimationFrame(frame);
  }
  const jump = (to) => { t = to; sync(); paint(); kick(); };
  /** Where an order rests when nothing may move: written, ready to send. Without the box, finished. */
  const rest = () => (scene ? marks().typed : marks().end);

  chips.forEach((c, i) => c.addEventListener("click", () => { order = i; playing = true; jump(still() ? rest() : 0); }));
  send.addEventListener("click", () => { playing = true; jump(still() ? marks().end : marks().press); });
  play.addEventListener("click", () => {
    if (still()) return jump(t < marks().end ? marks().end : marks().typed);
    playing = !playing; sync(); kick();
  });
  mq.addEventListener("change", () => jump(still() ? rest() : 0));
  addEventListener("pointermove", (e) => {
    if (!visible) return;
    const r = slot.getBoundingClientRect(), clamp = (v) => Math.max(-1, Math.min(1, v));
    pointer.toX = clamp((e.clientX - r.left - r.width / 2) / r.width); pointer.toY = clamp((e.clientY - r.top - r.height / 2) / r.height);
  }, { passive: true });
  new ResizeObserver(paint).observe(stage);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; kick(); }, { threshold: 0.1 }).observe(stage);

  jump(still() ? rest() : 0);
  root.classList.add("is-live");
}

const root = document.querySelector(".rc");
if (root) mount(root);
