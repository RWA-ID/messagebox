// messagebox.live home. The motion is CSS (scroll-driven), plus the 3D @ (public/at3d.js, from web/at3d.js),
// loaded only on wide screens with WebGL, just before its section scrolls into view.
(() => {
  const host = document.querySelector(".orbit-wrap");
  if (!host || !matchMedia("(min-width: 720px)").matches) return;
  try {
    const c = document.createElement("canvas");
    if (!(c.getContext("webgl2") || c.getContext("webgl"))) return;
  } catch { return; }
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    io.disconnect();
    const s = document.createElement("script");
    s.src = "/at3d.js"; s.async = true;
    document.head.appendChild(s);
  }, { rootMargin: "600px 0px" });
  io.observe(host);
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
