// messagebox.live landing page motion. One orchestrated zoom through the @, plus motion that
// answers scrolling: mail arriving in the demo inbox and the code panel following the step you read.
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

  const zoom = $("zoom"), stage = $("stage"), address = document.querySelector(".address");
  const at = $("at"), local = $("local"), foot = $("heroFoot"), portal = $("portal"), line = $("portalLine"), cue = $("cue"), bar = $("bar");

  // ---------------------------------------------------------------- typing the local part
  const names = ["agent", "scout", "ledger", "support-bot", "research", "billing", "johnny"];
  let paused = false, dirty = true;
  async function typeLoop() {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    let i = 0;
    await wait(1600);
    for (;;) {
      while (paused) await wait(200);
      const next = names[++i % names.length];
      for (let n = local.textContent.length; n > 0; n--) {
        while (paused) await wait(200);
        local.textContent = local.textContent.slice(0, -1); dirty = true; await wait(45);
      }
      for (const ch of next) {
        while (paused) await wait(200);
        local.textContent += ch; dirty = true; await wait(85);
      }
      await wait(2200);
    }
  }

  // ---------------------------------------------------------------- the zoom
  let cx = 0, cy = 0, maxR = 0;
  function measure() {
    const prev = address.style.transform;
    address.style.transform = "none";
    const a = at.getBoundingClientRect(), s = stage.getBoundingClientRect(), h = address.getBoundingClientRect();
    address.style.transform = prev;
    // The @'s visual centre sits a little below the middle of its line box.
    cx = a.left + a.width / 2 - s.left;
    cy = a.top + a.height * 0.56 - s.top;
    address.style.transformOrigin = `${a.left + a.width / 2 - h.left}px ${a.top + a.height * 0.56 - h.top}px`;
    maxR = Math.hypot(Math.max(cx, s.width - cx), Math.max(cy, s.height - cy)) + 2;
    dirty = false;
  }

  function frame() {
    ticking = false;
    const r = zoom.getBoundingClientRect();
    const span = zoom.offsetHeight - innerHeight;
    const p = clamp(-r.top / span);
    paused = p > 0.01;
    if (p > 0) address.classList.add("settled"); else address.classList.remove("settled");
    if (dirty) measure();

    const z = clamp(p / 0.72);
    const scale = Math.pow(90, z * z);
    address.style.transform = `scale(${scale})`;
    address.style.visibility = scale > 60 ? "hidden" : "visible";

    const f = clamp(p / 0.14);
    foot.style.opacity = String(1 - f);
    foot.style.transform = `translateY(${f * 30}px)`;
    cue.style.opacity = String(1 - clamp(p / 0.05));

    const o = clamp((p - 0.16) / 0.5);
    portal.style.clipPath = `circle(${(o * o * maxR).toFixed(1)}px at ${cx.toFixed(1)}px ${cy.toFixed(1)}px)`;
    const t = clamp((p - 0.5) / 0.3);
    line.style.opacity = String(t);
    line.style.transform = `scale(${0.82 + 0.18 * t})`;

    // The bar turns light over anything dark.
    let dark = p > 0.55 && r.bottom > 40;
    if (!dark) for (const d of document.querySelectorAll(".dark")) {
      const b = d.getBoundingClientRect();
      if (b.top < 40 && b.bottom > 40) { dark = true; break; }
    }
    bar.classList.toggle("on-dark", dark);

    asiFrame();
  }

  // ---------------------------------------------------------------- .asi: the name drops into its address
  const asi = $("asi"), from = document.querySelector(".asi-map .from"), drop = document.querySelector(".asi-map .drop"), to = document.querySelector(".asi-map .to");
  function asiFrame() {
    const b = asi.getBoundingClientRect();
    const q = clamp((innerHeight - b.top) / (innerHeight * 0.9));
    const e = 1 - Math.pow(1 - q, 3);
    from.style.transform = `translateY(${(1 - e) * 40}px)`;
    from.style.opacity = String(clamp(q * 2));
    drop.style.transform = `scaleY(${clamp((q - 0.3) / 0.35)})`;
    drop.style.transformOrigin = "top";
    to.style.transform = `translateY(${(1 - clamp((q - 0.5) / 0.4)) * -24}px)`;
    to.style.opacity = String(clamp((q - 0.5) / 0.4));
  }

  let ticking = false;
  const request = () => { if (!ticking) { ticking = true; requestAnimationFrame(frame); } };

  // ---------------------------------------------------------------- mail arriving in the demo inbox
  const inbox = $("demoInbox"), count = $("demoCount");
  const mails = [...document.querySelectorAll("#mails .mail")];
  function deliver() {
    let n = 0;
    mails.slice().reverse().forEach((m, i) => {
      setTimeout(() => {
        m.classList.add("arrived", "fresh");
        count.textContent = `${++n} new`;
        setTimeout(() => m.classList.remove("fresh"), 1800);
      }, reduced ? 0 : 500 + i * 900);
    });
  }

  // ---------------------------------------------------------------- steps drive the code panel
  const steps = [...document.querySelectorAll(".step")];
  const codes = [...document.querySelectorAll("#codeSwap pre")];
  const show = (k) => {
    steps.forEach((s) => s.classList.toggle("is-active", s.dataset.step === k));
    codes.forEach((c) => c.classList.toggle("is-active", c.dataset.code === k));
  };
  const stepObs = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) show(e.target.dataset.step);
  }, { rootMargin: "-45% 0px -45% 0px" });
  steps.forEach((s) => stepObs.observe(s));

  const inboxObs = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { inbox.classList.add("in-view"); deliver(); inboxObs.disconnect(); }
  }, { threshold: 0.35 });
  inboxObs.observe(inbox);

  if (reduced) {
    address.classList.add("settled");
    return;
  }
  // The load animation sets transform; hand transform back to the zoom once it ends.
  address.addEventListener("animationend", () => { address.style.animation = "none"; request(); }, { once: true });
  foot.addEventListener("animationend", () => { foot.style.animation = "none"; request(); }, { once: true });
  addEventListener("scroll", request, { passive: true });
  addEventListener("resize", () => { dirty = true; request(); });
  document.fonts?.ready.then(() => { dirty = true; request(); });
  request();
  typeLoop();
})();
