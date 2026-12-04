/*
  /api/data — the whole back end, running on Cloudflare Pages Functions.

  Passwords are set from the site itself, not from a dashboard:

    - While nobody has claimed the site yet, /staff/ offers to set the owner and
      staff passwords. The first person to do it owns it. That offer is only open
      for a short while after a deploy, so the site cannot sit unclaimed and be
      taken later by whoever stumbles on the address.
    - Afterwards the owner can change either password from inside the site.

  Passwords are never stored as typed. Each is kept as a PBKDF2-SHA256 hash with
  its own random salt, so the stored rows are no use to anyone who reads them.

  GET   anyone, no sign-in: the current brackets. With ?since=<rev> and nothing
        changed, the answer is a few bytes instead of the whole bracket.
  POST  { claim: {...} }      set the passwords, once, while the window is open
        { passwords: {...} }  owner changes a password
        { tournaments, ... }  save the brackets
          owner  everything
          staff  match results only — may not add, rename or delete a
                 tournament, change its teams or settings, or build a bracket.
        The server enforces that itself, so the limit is real.

  Storage is D1 (binding: DB). The brackets row carries its own version, and a
  save only lands if that version is still the one the page started from, so two
  people saving at the same moment can never quietly overwrite each other.
*/

/* Replaced at build time. Fixes when the claim window opened. */
const BUILD_TIME = 1796359562524;
const CLAIM_WINDOW_MS = 24 * 60 * 60 * 1000;

const EMPTY = { tournaments: {} };
const LOCKED = ['name', 'game', 'teamSize', 'desc', 'rules', 'participants', 'settings', 'createdAt'];
const ITERATIONS = 100000;
const MIN_PASSWORD = 6;
const MAX_PASSWORD = 200;

const json = (body, status, extra) =>
  new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign(
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      extra || {}
    )
  });

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256)
  );
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await derive(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(bits)}`;
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function matches(password, stored) {
  if (typeof password !== 'string' || !password || typeof stored !== 'string' || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 2000000) return false;
  let salt, want;
  try { salt = unb64(parts[2]); want = unb64(parts[3]); } catch (e) { return false; }
  return equalBytes(await derive(password, salt, iterations), want);
}

/* An emergency way back in if the owner password is ever lost: set OWNER_KEY in
   the Cloudflare dashboard and redeploy. Nothing needs it in normal use. */
function envOwner(given, env) {
  const spare = env.OWNER_KEY || '';
  if (!spare || typeof given !== 'string') return false;
  return equalBytes(new TextEncoder().encode(given), new TextEncoder().encode(spare)) && given.length === spare.length;
}

async function ensure(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)').run();
  await db.prepare('INSERT OR IGNORE INTO state (id, rev, body) VALUES (1, 0, ?1)').bind(JSON.stringify(EMPTY)).run();
  await db.prepare('CREATE TABLE IF NOT EXISTS auth (id INTEGER PRIMARY KEY, owner TEXT, staff TEXT, claimed_at INTEGER)').run();
}

async function readAuth(db) {
  const row = await db.prepare('SELECT owner, staff, claimed_at FROM auth WHERE id = 1').first();
  return row || null;
}

async function read(db) {
  const row = await db.prepare('SELECT rev, body FROM state WHERE id = 1').first();
  if (!row) return { tournaments: {}, rev: 0, updatedAt: 0 };
  let body;
  try { body = JSON.parse(row.body); } catch (e) { body = { tournaments: {} }; }
  return {
    tournaments: body.tournaments && typeof body.tournaments === 'object' ? body.tournaments : {},
    updatedAt: Number(body.updatedAt) || 0,
    rev: Number(row.rev) || 0
  };
}

async function roleOf(request, env, auth) {
  const given = request.headers.get('x-staff-key') || '';
  if (!given) return null;
  if (envOwner(given, env)) return 'owner';
  if (!auth) return null;
  if (await matches(given, auth.owner)) return 'owner';
  if (await matches(given, auth.staff)) return 'staff';
  return null;
}

function badPassword(v, what) {
  if (typeof v !== 'string' || v.length < MIN_PASSWORD) return `The ${what} password must be at least ${MIN_PASSWORD} characters.`;
  if (v.length > MAX_PASSWORD) return `The ${what} password is too long.`;
  if (v !== v.trim()) return `The ${what} password cannot start or end with a space.`;
  return null;
}

/* null when a staff password may save this change, else the reason it may not. */
function staffChangeRefused(before, after) {
  const ids = Object.keys(after);
  if (ids.length !== Object.keys(before).length || ids.some((id) => !before[id])) {
    return 'Only the owner password can create or delete a tournament.';
  }
  for (const id of ids) {
    for (const field of LOCKED) {
      if (JSON.stringify(before[id][field]) !== JSON.stringify(after[id][field])) {
        return 'Only the owner password can change teams, settings or the bracket itself.';
      }
    }
    if ((before[id].matches || []).length !== (after[id].matches || []).length) {
      return 'Only the owner password can generate or reset a bracket.';
    }
  }
  return null;
}

export async function onRequest(context) {
  const { request, env } = context;

  if (!env.DB) {
    return json({ error: 'not_configured', message: 'The brackets database is not connected yet.' }, 503);
  }
  await ensure(env.DB);

  const auth = await readAuth(env.DB);
  const claimed = !!(auth && auth.owner);
  const claimOpen = !claimed && Date.now() - BUILD_TIME < CLAIM_WINDOW_MS;
  const role = await roleOf(request, env, auth);

  if (request.method === 'GET') {
    const data = await read(env.DB);
    const since = new URL(request.url).searchParams.get('since');
    if (since !== null && Number(since) === data.rev) {
      return json({ rev: data.rev, unchanged: true, role, claimed, claimOpen });
    }
    return json(Object.assign(data, { role, claimed, claimOpen }));
  }

  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
  }

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_body' }, 400); }

  /* ---- setting the passwords for the first time ---- */
  if (body && body.claim) {
    if (claimed) {
      return json({ error: 'already_claimed', message: 'This site already has an owner password.' }, 409);
    }
    if (!claimOpen) {
      return json({
        error: 'claim_closed',
        message: 'The window for setting the first password has closed. Ask for a fresh deploy, then set it right away.'
      }, 403);
    }
    const owner = body.claim.owner, staff = body.claim.staff;
    const problem = badPassword(owner, 'owner') || badPassword(staff, 'staff');
    if (problem) return json({ error: 'weak_password', message: problem }, 400);
    if (owner === staff) {
      return json({ error: 'weak_password', message: 'The owner and staff passwords must be different.' }, 400);
    }
    const done = await env.DB
      .prepare('INSERT INTO auth (id, owner, staff, claimed_at) VALUES (1, ?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET owner = ?1, staff = ?2, claimed_at = ?3 WHERE auth.owner IS NULL')
      .bind(await hashPassword(owner), await hashPassword(staff), Date.now())
      .run();
    if (!done.meta || done.meta.changes !== 1) {
      return json({ error: 'already_claimed', message: 'Someone set the password a moment before you did.' }, 409);
    }
    return json({ ok: true, claimed: true, role: 'owner' });
  }

  /* Everything below needs a password. */
  if (!claimed) {
    return json({ error: 'not_claimed', message: 'No password has been set on this site yet.' }, 503);
  }
  if (!role) {
    await new Promise((r) => setTimeout(r, 1200)); /* slows guessing */
    return json({ error: 'bad_key', message: 'Wrong password.' }, 401);
  }

  /* ---- the owner changing a password ---- */
  if (body && body.passwords) {
    if (role !== 'owner') {
      return json({ error: 'not_allowed', message: 'Only the owner password can change the passwords.' }, 403);
    }
    const { owner, staff } = body.passwords;
    if (owner === undefined && staff === undefined) {
      return json({ error: 'bad_body', message: 'Nothing to change.' }, 400);
    }
    const problem = (owner !== undefined && badPassword(owner, 'owner')) || (staff !== undefined && badPassword(staff, 'staff'));
    if (problem) return json({ error: 'weak_password', message: problem }, 400);
    const nextOwner = owner === undefined ? auth.owner : await hashPassword(owner);
    const nextStaff = staff === undefined ? auth.staff : await hashPassword(staff);
    if (owner !== undefined && staff !== undefined && owner === staff) {
      return json({ error: 'weak_password', message: 'The owner and staff passwords must be different.' }, 400);
    }
    await env.DB.prepare('UPDATE auth SET owner = ?1, staff = ?2 WHERE id = 1').bind(nextOwner, nextStaff).run();
    return json({ ok: true, changed: { owner: owner !== undefined, staff: staff !== undefined } });
  }

  /* ---- saving the brackets ---- */
  const next = body && body.tournaments;
  if (!next || typeof next !== 'object' || Array.isArray(next)) {
    return json({ error: 'bad_body', message: 'Expected a tournaments object.' }, 400);
  }
  const text = JSON.stringify({ tournaments: next, updatedAt: Date.now() });
  if (text.length > 4000000) {
    return json({ error: 'too_large', message: 'The brackets are too large. Delete old tournaments.' }, 413);
  }

  const current = await read(env.DB);
  if (Number(body.baseRev) !== current.rev) {
    return json({ error: 'conflict', current: Object.assign(current, { role, claimed }) }, 409);
  }

  if (role === 'staff') {
    const refused = staffChangeRefused(current.tournaments, next);
    if (refused) return json({ error: 'not_allowed', message: refused }, 403);
  }

  /* Only lands if nobody else moved the version in the meantime. */
  const done = await env.DB
    .prepare('UPDATE state SET rev = ?1, body = ?2 WHERE id = 1 AND rev = ?3')
    .bind(current.rev + 1, text, current.rev)
    .run();
  if (!done.meta || done.meta.changes !== 1) {
    const fresh = await read(env.DB);
    return json({ error: 'conflict', current: Object.assign(fresh, { role, claimed }) }, 409);
  }

  return json({ tournaments: next, updatedAt: JSON.parse(text).updatedAt, rev: current.rev + 1, role, claimed });
}
