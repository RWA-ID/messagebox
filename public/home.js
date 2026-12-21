// messagebox.live home. The motion is CSS (scroll-driven); this only copies a plan's buy request.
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
