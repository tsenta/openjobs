// openjobs.sh/api: the copy buttons, the request's language tabs and the example run.
// The page is complete without it: the first request and its finished run are in the HTML.
(() => {
  const RUNS = [
    {
      system: "Greenhouse",
      seconds: 22,
      jobUrl: "https://job-boards.greenhouse.io/example/jobs/4821",
      steps: [
        {
          label: "Résumé uploaded",
          at: 5
        },
        {
          label: "Contact details filled",
          at: 9
        },
        {
          label: "4 screening questions answered",
          at: 17
        }
      ]
    },
    {
      system: "Workday",
      seconds: 128,
      jobUrl: "https://example.wd5.myworkdayjobs.com/careers/job/R4821",
      steps: [
        {
          label: "Candidate account created",
          at: 21
        },
        {
          label: "Emailed link confirmed",
          at: 38
        },
        {
          label: "Work history and questions, 6 pages",
          at: 112
        }
      ]
    },
    {
      system: "Ashby",
      seconds: 38,
      jobUrl: "https://jobs.ashbyhq.com/example/4821",
      steps: [
        {
          label: "Résumé uploaded",
          at: 8
        },
        {
          label: "Contact details filled",
          at: 15
        },
        {
          label: "5 screening questions answered",
          at: 31
        }
      ]
    },
    {
      system: "iCIMS",
      seconds: 92,
      jobUrl: "https://careers-example.icims.com/jobs/4821",
      steps: [
        {
          label: "Candidate profile created",
          at: 24
        },
        {
          label: "Résumé and work history filled",
          at: 51
        },
        {
          label: "Screening questions answered",
          at: 80
        }
      ]
    }
  ];
  const track = (event, properties) => window.openjobsTrack?.(event, { page: "api", ...properties });
  const where = (element) => element.closest("header") ? "nav" : element.closest("footer") ? "closing" : element.closest("section[id]")?.id || "hero";
  const request = () => document.querySelector(".tsd-code pre:not([hidden])");

  // Copy buttons
  for (const button of document.querySelectorAll("[data-copy], [data-copy-request]")) {
    const label = button.querySelector("[data-label]");
    const text = label?.textContent;
    const icon = button.querySelector("svg:not([data-check])");
    const check = button.querySelector("[data-check]");
    const live = button.nextElementSibling;
    let reset;
    const show = (copied) => {
      icon.toggleAttribute("hidden", copied);
      check.toggleAttribute("hidden", !copied);
      if (label) label.textContent = copied ? "Copied. Paste it to your agent" : text;
      if (live) live.textContent = copied ? "Copied" : "";
    };
    button.addEventListener("click", async () => {
      const value = button.dataset.copy ?? request().textContent;
      const name = button.dataset.copy === undefined ? `${request().dataset.label} request` : label ? "agent prompt" : value;
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        return;
      }
      show(true);
      clearTimeout(reset);
      reset = setTimeout(() => show(false), 1800);
      track("api_copy_clicked", { copied: name, where: where(button) });
    });
  }

  for (const link of document.querySelectorAll("[data-event]")) {
    link.addEventListener("click", () => track(link.dataset.event, { where: where(link) }));
  }

  const press = (buttons, chosen) => {
    for (const button of buttons) button.setAttribute("aria-pressed", String(button === chosen));
  };

  // The request, in the chosen language
  const languages = document.querySelectorAll("[data-show]");
  for (const button of languages) {
    button.addEventListener("click", () => {
      press(languages, button);
      for (const pre of document.querySelectorAll(".tsd-code pre")) pre.hidden = pre.dataset.language !== button.dataset.show;
      document.querySelector("[data-copy-request]").setAttribute("aria-label", `Copy ${request().dataset.label} request`);
    });
  }

  // The example run: each system's median, sped up. With reduced motion it is finished at once.
  const card = document.querySelector(".tsd-run");
  const time = card.querySelector(".tsd-run-time");
  const caption = card.querySelector(".tsd-run-caption");
  const bar = card.querySelector(".tsd-run-track span");
  const list = card.querySelector(".tsd-run-steps");
  const last = list.querySelector(".tsd-run-last");
  const row = list.querySelector("li").cloneNode(true);
  let steps = [];
  let frame = 0;

  const duration = (seconds) => {
    const whole = Math.round(seconds);
    const minutes = Math.floor(whole / 60);
    return minutes ? `${minutes}m ${String(whole % 60).padStart(2, "0")}s` : `${whole}s`;
  };

  const draw = (run, elapsed) => {
    time.textContent = duration(elapsed);
    bar.style.transform = `scaleX(${elapsed / run.seconds})`;
    for (const [item, at] of steps) item.toggleAttribute("data-done", elapsed >= at);
    last.toggleAttribute("data-done", elapsed >= run.seconds);
  };

  const play = (run) => {
    cancelAnimationFrame(frame);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return draw(run, run.seconds);
    const length = Math.max(3200, run.seconds * 45);
    const start = performance.now();
    const tick = (now) => {
      const done = Math.min(1, Math.max(0, (now - start) / length));
      draw(run, done * run.seconds);
      if (done < 1) frame = requestAnimationFrame(tick);
    };
    draw(run, 0);
    frame = requestAnimationFrame(tick);
  };

  const choose = (run) => {
    for (const url of document.querySelectorAll("[data-job-url]")) url.textContent = run.jobUrl;
    caption.textContent = `Median time on a ${run.system} form, sped up here`;
    for (const item of list.querySelectorAll("li:not(.tsd-run-last)")) item.remove();
    steps = run.steps.map((step) => {
      const item = row.cloneNode(true);
      item.querySelector("[data-step]").textContent = step.label;
      item.querySelector(".tsd-run-at").textContent = duration(step.at);
      last.before(item);
      return [item, step.at];
    });
  };

  const systems = document.querySelectorAll("[data-run]");
  for (const button of systems) {
    button.addEventListener("click", () => {
      const run = RUNS[Number(button.dataset.run)];
      seen.disconnect();
      press(systems, button);
      choose(run);
      play(run);
      track("api_example_run_chosen", { system: run.system });
    });
  }

  // Plays once, when the card first comes into view.
  const seen = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    seen.disconnect();
    play(RUNS[0]);
  }, { threshold: 0.4 });
  choose(RUNS[0]);
  seen.observe(card);
})();
