# ZG Tournament Bracket

Live tournament brackets for Zodiacs Gaming.

- **Players:** https://zodiacsgaming.github.io/zg-bracket/ — no account, no sign-in, works on any phone.
- **Staff:** https://zodiacsgaming.github.io/zg-bracket/staff/ — score entry. Needs the staff key, pasted once per device.

All brackets live in `data/tournaments.json`. The staff page writes it through the GitHub API with a
fine-grained token that is stored only in the staff member's own browser, never in this repository.

Rebuild from source with `node build.js` (source kept outside this repo).
