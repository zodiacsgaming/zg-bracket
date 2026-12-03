import { getStore } from '@netlify/blobs';

/*
  One endpoint for the brackets.

  GET  /api/data            anyone, no sign-in: the current brackets.
  POST /api/data            staff only: replaces them. Needs the x-staff-key header
                            to match the STAFF_KEY environment variable, and a rev
                            that matches the stored one, so two people saving at the
                            same moment cannot silently overwrite each other.
*/

const KEY = 'tournaments';
const EMPTY = { tournaments: {}, updatedAt: 0, rev: 0 };

const json = (body, status, extra) =>
  new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign(
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      extra || {}
    )
  });

/* Constant-time compare so the password cannot be guessed a character at a time. */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) diff |= (ab[i] || 0) ^ (bb[i] || 0);
  return diff === 0;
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

export default async (req) => {
  const store = getStore('zg-brackets');

  if (req.method === 'GET') {
    return json(await read(store));
  }

  if (req.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' });
  }

  const expected = process.env.STAFF_KEY || '';
  if (!expected) {
    return json({ error: 'not_configured', message: 'No staff password is set on the site yet.' }, 503);
  }
  if (!sameSecret(req.headers.get('x-staff-key') || '', expected)) {
    return json({ error: 'bad_key', message: 'Wrong staff password.' }, 401);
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
  const size = JSON.stringify(body.tournaments).length;
  if (size > 4000000) {
    return json({ error: 'too_large', message: 'The brackets are too large. Delete old tournaments.' }, 413);
  }

  const current = await read(store);
  if (Number(body.baseRev) !== current.rev) {
    return json({ error: 'conflict', current }, 409);
  }

  const next = { tournaments: body.tournaments, updatedAt: Date.now(), rev: current.rev + 1 };
  await store.setJSON(KEY, next);
  return json(next);
};

export const config = { path: '/api/data' };
