// messagebox.live home. The motion is CSS (scroll-driven), plus two scripts with 3D, each loaded just before
// its section scrolls into view: the @ (web/at3d.js, wide screens only) and the remote control demo
// (web/remote-demo.js). They share one copy of three.js, public/three-shared.js.
(() => {
  const webgl = () => {
    try {
      const c = document.createElement("canvas");
      return !!(c.getContext("webgl2") || c.getContext("webgl"));
    } catch { return false; }
  };
  const near = (host, src) => {
    if (!host) return;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const s = document.createElement("script");
      s.type = "module"; s.src = src;
      document.head.appendChild(s);
    }, { rootMargin: "600px 0px" });
    io.observe(host);
  };
  if (matchMedia("(min-width: 720px)").matches && webgl()) near(document.querySelector(".orbit-wrap"), "/at3d.js");
  near(document.querySelector(".rc-stage"), "/remote-demo.js"); // works without WebGL too, minus the box
})();

document.querySelectorAll(".tier-btn").forEach((b) => {
  b.addEventListener("click", async () => {
    const label = b.textContent;
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      b.textContent = "Copied. Run it from your agent";
    } catch {
      b.textContent = b.dataset.copy;
    }
    setTimeout(() => (b.textContent = label), 2600);
  });
});
