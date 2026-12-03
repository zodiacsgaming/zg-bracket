import { getStore } from '@netlify/blobs';

/*
  One endpoint for the brackets.

  GET  /api/data   anyone, no sign-in: the current brackets. If the caller sends a
                   password that matches, the answer also says which role it is, so
                   the page can show the right buttons.
  POST /api/data   needs a password:
                     OWNER_KEY  everything
                     STAFF_KEY  match results only — may not add, rename or delete a
                                tournament, change its teams, or change its settings.
                   The server checks that itself, so the limit is real and not just
                   hidden buttons.
*/

const KEY = 'tournaments';
const EMPTY = { tournaments: {}, updatedAt: 0, rev: 0 };
/* What a staff password may never change on a tournament. */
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

function roleOf(req) {
  const given = req.headers.get('x-staff-key') || '';
  if (!given) return null;
  const owner = process.env.OWNER_KEY || '';
  const staff = process.env.STAFF_KEY || '';
  if (sameSecret(given, owner)) return 'owner';
  if (sameSecret(given, staff)) return 'staff';
  return null;
}

async function read(store) {
  try {
    const got = await store.get(KEY, { type: 'json' });
    if (!got || typeof got !== 'object') return Object.assign({}, EMPTY);
    got.tournaments = got.tournaments && typeof got.tournaments === 'object' ? got.tournaments : {};
    got.rev = Number(got.rev) || 0;
    return got;
  } catch (e) {
    return Object.assign({}, EMPTY);
  }
}

/* null when a staff password may save this change, else the reason it may not. */
function staffChangeRefused(before, after) {
  const ids = Object.keys(after), was = Object.keys(before);
  if (ids.length !== was.length || ids.some((id) => !before[id])) {
    return 'Only the owner password can create or delete a tournament.';
  }
  for (const id of ids) {
    for (const field of LOCKED) {
      if (JSON.stringify(before[id][field]) !== JSON.stringify(after[id][field])) {
        return 'Only the owner password can change teams, settings or the bracket itself.';
      }
    }
    const hadBracket = (before[id].matches || []).length;
    const hasBracket = (after[id].matches || []).length;
    if (hadBracket !== hasBracket) {
      return 'Only the owner password can generate or reset a bracket.';
    }
  }
  return null;
}

export default async (req) => {
  const store = getStore('zg-brackets');
  const role = roleOf(req);

  if (req.method === 'GET') {
    const data = await read(store);
    data.role = role;
    data.configured = !!(process.env.OWNER_KEY || process.env.STAFF_KEY);
    /* A poll that already has this version gets a few bytes back, not the whole bracket.
       Hundreds of viewers refreshing every half minute would otherwise cost real bandwidth. */
    const since = new URL(req.url).searchParams.get('since');
    if (since !== null && Number(since) === data.rev) {
      return json({ rev: data.rev, unchanged: true, role: role, configured: data.configured });
    }
    return json(data);
  }

  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
  }

  if (!process.env.OWNER_KEY && !process.env.STAFF_KEY) {
    return json({ error: 'not_configured', message: 'No passwords are set on the site yet.' }, 503);
  }
  if (!role) {
    /* Slow a guessing attempt down; it is not a cure for a short password. */
    await new Promise((r) => setTimeout(r, 1200));
    return json({ error: 'bad_key', message: 'Wrong password.' }, 401);
  }

  let body;
  try {
    body = await req.json();
  } catch (e) {
    return json({ error: 'bad_body' }, 400);
  }
  if (!body || typeof body.tournaments !== 'object' || body.tournaments === null || Array.isArray(body.tournaments)) {
    return json({ error: 'bad_body', message: 'Expected a tournaments object.' }, 400);
  }
  if (JSON.stringify(body.tournaments).length > 4000000) {
    return json({ error: 'too_large', message: 'The brackets are too large. Delete old tournaments.' }, 413);
  }

  const current = await read(store);
  if (Number(body.baseRev) !== current.rev) {
    return json({ error: 'conflict', current: Object.assign({}, current, { role }) }, 409);
  }

  if (role === 'staff') {
    const refused = staffChangeRefused(current.tournaments, body.tournaments);
    if (refused) return json({ error: 'not_allowed', message: refused }, 403);
  }

  const next = { tournaments: body.tournaments, updatedAt: Date.now(), rev: current.rev + 1 };
  await store.setJSON(KEY, next);
  return json(Object.assign({}, next, { role }));
};

export const config = { path: '/api/data' };
