# ZG Tournament Bracket

Live single-elimination brackets for Zodiacs Gaming tournaments.

- **Players:** https://zg-bracket.pages.dev/ — view only, no sign-in, no account.
- **Staff:** https://zg-bracket.pages.dev/staff/ — needs a password.

## The two passwords

| Password | Can do |
|---|---|
| `OWNER_KEY` | Everything: create and delete tournaments, add and rename teams, build or reset a bracket, enter results. |
| `STAFF_KEY` | Enter match results only. |

The limit on the staff password is enforced by the server, in
`functions/api/data.js` — not by hiding buttons. A staff password that tries an
owner-only change is refused with a 403 even if the request is sent by hand.

## How it is hosted

Cloudflare Pages, deployed from this repo on every push to `main`.

- Static pages: `index.html`, `staff/index.html`, `404.html`
- Back end: `functions/api/data.js`, which Cloudflare serves at `/api/data`
- Storage: one row in a Cloudflare **D1** database, bound to the Pages project
  as `DB`

Nothing to install, no build step, no dependencies.

### Settings on the Pages project

1. **Settings → Functions → D1 database bindings:** variable name `DB`, bound to
   the `zg-bracket` database.
2. **Settings → Environment variables:** `OWNER_KEY` and `STAFF_KEY`, both as
   **Secret**, on Production.

Until both are set, the site loads and shows brackets but refuses every save
with a clear message.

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
