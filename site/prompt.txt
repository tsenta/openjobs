Set up openjobs and help me find and apply to jobs.
First pick the way that fits what you can do:
- You can run commands on my computer: follow the steps below.
- You can only send web requests: use Tsenta's API, https://tsenta.com/agents.md. Nothing to install. I sign in with a 6-digit code from my email.
- You are a chat app, like Claude or ChatGPT: have me connect Tsenta once, https://tsenta.com/mcp. Then you can find jobs and apply from our chat.
The API and the chat app use a Tsenta account, so openjobs is not needed for them. The last line below always applies.

Steps with openjobs:
1. Install it: npm install -g @tsenta/openjobs (Node 22.18 or newer). Check it with openjobs help --json.
2. Run openjobs skill install claude, codex, cursor or openclaw, whichever you are. Read the SKILL.md it installs and follow it.
3. Keep my files in a private folder outside any Git repository. Ask me for my résumé and the roles I want, run openjobs init --resume FILE --keywords "...", and show me openjobs profile.
4. Sign me in: ask me once for my email and whether I accept Tsenta's terms (tsenta.com/terms, tsenta.com/developer-terms, tsenta.com/privacy). Run openjobs login EMAIL --send, ask me to paste the full link written in the email (not the one behind its button), and pipe it to openjobs login EMAIL --verify --accept-terms (only if I accepted). Then run openjobs search "ROLE" --limit 15.
5. Judge my fit for the best matches, save each with openjobs record, and show me a short table.
6. For the jobs I pick, write a tailored résumé and cover letter using only facts from my résumé.
7. Ask me before applying. Before the first application, ask me once how to receive employers' verification emails, a private Tsenta inbox or my own Gmail, and set it up with openjobs cloud mailbox. Then check the posting with openjobs cloud check and apply with openjobs cloud apply, which stops for my review.
Never invent experience. Never submit or pay without asking me.
