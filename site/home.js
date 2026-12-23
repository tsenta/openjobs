// The home page's terminal tabs, copy buttons for commands, and the fit card's count up to its score.
// The page is complete without it: the first screen and the finished score are in the HTML.
(() => {
  const tabs = document.querySelectorAll("[data-show]");
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      for (const other of tabs) other.setAttribute("aria-pressed", String(other === tab));
      for (const screen of document.querySelectorAll("[data-screen]")) screen.hidden = screen.dataset.screen !== tab.dataset.show;
    });
  }

  for (const button of document.querySelectorAll("[data-copy]")) {
    const [icon, check] = button.querySelectorAll("svg");
    let reset;
    const show = (copied) => {
      icon.toggleAttribute("hidden", copied);
      check.toggleAttribute("hidden", !copied);
    };
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
      } catch {
        return;
      }
      show(true);
      clearTimeout(reset);
      reset = setTimeout(() => show(false), 1800);
      window.openjobsTrack?.("copy_command", { command: button.dataset.copy });
    });
  }

  const card = document.querySelector("[data-fit]");
  if (!card || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const score = card.querySelector("[data-score]");
  const bar = card.querySelector(".tsd-run-track span");
  const steps = [...card.querySelectorAll(".tsd-run-steps li")];
  const final = Number(score.textContent);
  const length = 2600;

  const draw = (done) => {
    score.textContent = String(Math.round(final * done));
    bar.style.transform = `scaleX(${done})`;
    steps.forEach((step, index) => step.toggleAttribute("data-done", done >= (index + 1) / steps.length));
  };
  // Plays once, when the card first comes into view.
  const seen = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    seen.disconnect();
    const start = performance.now();
    const tick = (now) => {
      const done = Math.min(1, Math.max(0, (now - start) / length));
      draw(done);
      if (done < 1) requestAnimationFrame(tick);
    };
    draw(0);
    requestAnimationFrame(tick);
  }, { threshold: 0.3 });
  seen.observe(card);
})();
