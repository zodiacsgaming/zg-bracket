# ZG Tournament Bracket

Live tournament brackets for Zodiacs Gaming.

- **Players:** https://zg-bracket.netlify.app/ — no account, no sign-in, works on any phone.
- **Staff:** https://zg-bracket.netlify.app/staff/ — score entry; asks once for the staff password.

The brackets are stored by the site itself (`netlify/functions/data.mjs` + Netlify Blobs).
`GET /api/data` is public. `POST /api/data` requires the `STAFF_KEY` environment variable
to match, so the password never appears in the pages and players cannot change anything.

To change the staff password: Netlify → Project configuration → Environment variables → `STAFF_KEY`.
