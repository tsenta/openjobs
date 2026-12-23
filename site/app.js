// Page analytics (site/analytics.js), loaded from here so every page that has app.js gets it.
{
  const analytics = document.createElement("script");
  analytics.src = "/analytics.js";
  analytics.async = true;
  document.head.appendChild(analytics);
}

// The Copy prompt buttons. Without JavaScript they are links to the prompt on the page.
(() => {
  const source = document.getElementById("prompt-text");
  if (!source) return;
  const text = source.textContent;

  const selectPrompt = () => {
    source.scrollIntoView({ block: "center", behavior: "smooth" });
    source.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(source);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const show = (button, label) => {
    const target = button.querySelector("[data-label]");
    if (!target) return;
    clearTimeout(button._reset);
    const [icon, check] = button.querySelectorAll("svg");
    const copied = (yes) => {
      icon?.toggleAttribute("hidden", yes);
      check?.toggleAttribute("hidden", !yes);
    };
    target.textContent = label;
    copied(label === "Copied");
    button._reset = setTimeout(() => {
      target.textContent = "Copy prompt";
      copied(false);
    }, 2200);
  };

  for (const button of document.querySelectorAll("[data-copy-prompt]")) {
    button.hidden = false;
    if (button.tagName === "A") button.setAttribute("role", "button");
    button.setAttribute("aria-live", "polite");
    const where = button.closest("header") ? "header" : button.closest("footer") ? "closing" : button.closest("section[id]")?.id || "hero";
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      try {
        if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
        await navigator.clipboard.writeText(text);
        show(button, "Copied");
        window.openjobsTrack?.("copy_prompt", { where, result: "copied" });
      } catch {
        selectPrompt();
        show(button, "Selected. Press Ctrl+C or ⌘C");
        window.openjobsTrack?.("copy_prompt", { where, result: "selected" });
      }
    });
  }
})();
