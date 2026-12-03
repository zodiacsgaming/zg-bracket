/*
  /api/data — the whole back end, running on Cloudflare Pages Functions.

  GET   anyone, no sign-in: the current brackets. With ?since=<rev> and nothing
        changed, the answer is a few bytes instead of the whole bracket.
  POST  needs a password:
          OWNER_KEY  everything
          STAFF_KEY  match results only — may not add, rename or delete a
                     tournament, change its teams or settings, or build a bracket.
        The server enforces that itself, so the limit is real.

  Storage is one row in D1 (binding: DB). The row carries its own version, and a
  save only lands if that version is still the one the page started from, so two
  people saving at the same moment can never quietly overwrite each other.
*/

const EMPTY = { tournaments: {} };
const LOCKED = ['name', 'game', 'teamSize', 'desc', 'rules', 'participants', 'settings', 'createdAt'];

const json = (body, status, extra) =>
  new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign(
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      extra || {}
    )
  });

/* Constant-time compare, so a password cannot be found one character at a time. */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) diff |= (ab[i] || 0) ^ (bb[i] || 0);
  return diff === 0;
}

function roleOf(request, env) {
  const given = request.headers.get('x-staff-key') || '';
  if (!given) return null;
  if (sameSecret(given, env.OWNER_KEY || '')) return 'owner';
  if (sameSecret(given, env.STAFF_KEY || '')) return 'staff';
  return null;
}

async function ensure(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)').run();
  await db.prepare('INSERT OR IGNORE INTO state (id, rev, body) VALUES (1, 0, ?1)').bind(JSON.stringify(EMPTY)).run();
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

  const role = roleOf(request, env);
  const configured = !!(env.OWNER_KEY || env.STAFF_KEY);

  if (request.method === 'GET') {
    const data = await read(env.DB);
    const since = new URL(request.url).searchParams.get('since');
    if (since !== null && Number(since) === data.rev) {
      return json({ rev: data.rev, unchanged: true, role, configured });
    }
    return json(Object.assign(data, { role, configured }));
  }

  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
  }

  if (!configured) {
    return json({ error: 'not_configured', message: 'No passwords are set on the site yet.' }, 503);
  }
  if (!role) {
    await new Promise((r) => setTimeout(r, 1200)); /* slows guessing; not a cure for a short password */
    return json({ error: 'bad_key', message: 'Wrong password.' }, 401);
  }

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_body' }, 400); }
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
    return json({ error: 'conflict', current: Object.assign(current, { role }) }, 409);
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
    return json({ error: 'conflict', current: Object.assign(fresh, { role }) }, 409);
  }

  return json({ tournaments: next, updatedAt: JSON.parse(text).updatedAt, rev: current.rev + 1, role, configured });
}
