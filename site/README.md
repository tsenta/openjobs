# openjobs.sh site

The landing page for openjobs.sh. Plain static files, no build step, no third-party scripts.

- `index.html`, `styles.css`, `404.html`: the page. `app.js` only runs the Copy prompt buttons; without it they link to the prompt on the page.
- `prompt.txt` and `agent.md`: the setup prompt the button copies. Keep both identical to the `#prompt-text` block in `index.html`.
- `llms.txt`: a short description for agents.
- `assets/fonts`: DM Sans and Newsreader (SIL Open Font License, see the license files).
- `vercel.json`: clean URLs and headers. Deploy with `site/` as the project root.

Preview: `python3 -m http.server -d site 8000`, then open http://localhost:8000.
