# ZG Bracketing System

Live single-elimination brackets for Zodiacs Gaming tournaments.

- **Players:** https://tournament-bracket-2fz.pages.dev/ — view only, no sign-in, no account.
- **Staff:** https://tournament-bracket-2fz.pages.dev/staff/ — needs a password.

## The two passwords

Both are set **from the site itself**, never from a dashboard.

- On a freshly deployed site nobody owns it yet. The staff page offers to set
  the owner and staff passwords, and the first person to do it owns the site.
  That offer is only open for 24 hours after a deploy, so an unclaimed site
  cannot be taken later by whoever stumbles on the address. If it closes before
  you get there, redeploy and the window reopens.
- Afterwards the owner changes either password in the same box.

| Password | Can do |
|---|---|
| Owner | Everything: create and delete tournaments, add and rename teams, build or reset a bracket, enter results, change both passwords. |
| Staff | Enter match results only. |

Neither is stored as typed: each is kept as a PBKDF2-SHA256 hash (100,000
iterations) with its own random salt, so the rows are no use to anyone who
reads them.

The limit on the staff password is enforced by the server, in
`functions/api/data.js` — not by hiding buttons. A staff password that tries an
owner-only change is refused with a 403 even if the request is sent by hand.

If the owner password is ever lost, set `OWNER_KEY` as an environment variable
on the Pages project and redeploy; it opens the site so a new password can be
set. Nothing needs it in normal use.

## How it is hosted

Cloudflare Pages, deployed from this repo on every push to `main`.

- Static pages: `index.html`, `staff/index.html`, `404.html`
- Back end: `functions/api/data.js`, which Cloudflare serves at `/api/data`
- Storage: one row in a Cloudflare **D1** database, bound to the Pages project
  as `DB`

Nothing to install, no build step, no dependencies.

### Settings on the Pages project

One binding, and nothing else: **Settings → Bindings**, variable name `DB`,
bound to the `zg-bracket` D1 database. A binding only takes effect on the next
deploy. Until it is there, the site loads but refuses every save with a clear
message.

## Saving at the same time

Each save carries the version it started from. If someone else saved first, the
server refuses it with a 409 and returns the current state; the page reloads and
replays the change once. So a result entered by two people at the same moment is
never silently lost.

## Source and tests

The source, the build script and the tests live separately from this repo
(`zgsite`): `src/engine.js` (bracket logic), `src/app.js` (the whole UI),
`build.js` (inlines everything into the two pages), `test/fn.mjs` (the back-end
rules), `test/e2e.py` (the site in a real browser).
