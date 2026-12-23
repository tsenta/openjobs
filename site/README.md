# openjobs.sh site

The landing page for openjobs.sh. Plain static files, no build step, no third-party scripts.

- `index.html`, `404.html`: the home page, in the same look as `/api`. They use `api.css` for it and `home.css` for what only they have. `app.js` runs the Copy prompt buttons (without it they link to the prompt on the page) and loads analytics; `home.js` runs the terminal's tabs, the command copy buttons and the fit card's count.
- `api.html`, `api.css`, `api.js`: openjobs.sh/api, the page for the Tsenta API. `api.md` is its text for agents, and `.well-known/agent-skills` holds the skill its prompt names (also at `/api/SKILL.md`). Change the words in all three, and the `digest` in `index.json` (sha256 of `SKILL.md`) with the skill. The page is not named `api/index.html` because Vercel builds an `api` folder as functions.
- `prompt.txt` and `agent.md`: the setup prompt the button copies. Keep both identical to the `#prompt-text` block in `index.html`.
- `llms.txt`: a short description for agents.
- `assets/fonts`: Hedvig Letters Serif, Hanken Grotesk and Geist Mono (SIL Open Font License, see the license files).
- `vercel.json`: clean URLs and headers. `/j/<id>`, a page for one job, is served by Tsenta, which sets its own headers. Deploy with `site/` as the project root.

Preview: `python3 -m http.server -d site 8000`, then open http://localhost:8000.
