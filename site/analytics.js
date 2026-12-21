// Page analytics for openjobs.sh (PostHog). Runs only on openjobs.sh itself, so forks,
// previews and local copies of this site send nothing. Requests go through /ingest on
// this domain (rewritten in vercel.json), so the page loads no third-party script.
(() => {
  const host = location.hostname;
  if (host !== "openjobs.sh" && host !== "www.openjobs.sh") {
    window.openjobsTrack = () => {};
    return;
  }

  const queue = [];
  window.openjobsTrack = (event, properties) => {
    if (window.posthog?.__loaded) window.posthog.capture(event, properties);
    else queue.push([event, properties]);
  };

  const script = document.createElement("script");
  script.src = "/ingest/static/array.js";
  script.async = true;
  script.onload = () => {
    const posthog = window.posthog;
    if (!posthog?.init) return;
    posthog.init("phc_FPObTVwh8Fl58Pp7DbyYsu5q8cGBHiFwBuR1EV46XXv", {
      api_host: "/ingest",
      ui_host: "https://us.posthog.com",
      person_profiles: "identified_only",
      capture_pageview: true,
      capture_pageleave: true,
      autocapture: true,
      enable_heatmaps: true,
      capture_dead_clicks: true,
      disable_session_recording: true,
      loaded: (instance) => {
        instance.register({ site: "openjobs.sh" });
        for (const [event, properties] of queue.splice(0)) instance.capture(event, properties);
      },
    });
  };
  document.head.appendChild(script);
})();
