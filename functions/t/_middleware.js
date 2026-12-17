/*
  /t/<id> — the player link for one tournament.

  Why this exists: the app routes on the hash (/#<id>), and a hash is never
  sent to the server, so nothing could tell Facebook, Messenger or Discord
  which bracket a link pointed at — every preview read the same site title.
  Those crawlers also do not run JavaScript, so the page cannot fix it itself.

  This serves the ordinary player page but rewrites the title and the Open
  Graph tags from the tournament's own name, read from D1. The page then picks
  the id out of the path and opens that bracket.

  Scoped to /t/ on purpose: it is middleware under functions/t/, so it can
  never sit in front of /api/data, which carries the live scoring.
*/

/* Replaced at build time with the site's own name. */
const SITE_TITLE = "CGS3 Tournament Bracket";

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/t\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (!match) return next();
  const id = match[1];

  /* The player page as published. A plain subrequest, so this does not depend
     on the ASSETS binding being present. /index.html is a static file and is
     not routed through this middleware, so there is no loop. */
  const page = await fetch(new URL('/index.html', url.origin).href, {
    headers: { 'accept': 'text/html' },
    cf: { cacheTtl: 60 }
  });

  const mark = (res, why) => {
    const out = new Response(res.body, res);
    out.headers.set('x-zg-preview', why);
    out.headers.set('cache-control', 'public, max-age=60');
    return out;
  };

  if (!env.DB) return mark(page, 'no-db');

  let t = null, err = '';
  try {
    const row = await env.DB.prepare('SELECT body FROM state WHERE id = 1').first();
    if (row) t = (JSON.parse(row.body).tournaments || {})[id] || null;
  } catch (e) {
    err = String((e && e.message) || e).slice(0, 80);
  }
  if (!t || !t.name) return mark(page, err ? 'error:' + err : 'not-found');

  const teams = (t.participants || []).filter(Boolean).length;
  const title = t.name + ' · ' + SITE_TITLE;
  const desc = [t.game, t.teamSize, teams ? teams + ' teams' : '', 'Live bracket by Zodiacs Gaming']
    .filter(Boolean).join(' · ');

  const rewritten = new HTMLRewriter()
    .on('title', { element(el) { el.setInnerContent(title); } })
    .on('meta[name="description"]', { element(el) { el.setAttribute('content', desc); } })
    .on('meta[property="og:title"]', { element(el) { el.setAttribute('content', title); } })
    .on('meta[property="og:description"]', { element(el) { el.setAttribute('content', desc); } })
    .on('meta[property="og:url"]', { element(el) { el.setAttribute('content', url.href); } })
    .transform(page);

  return mark(rewritten, 'rewritten');
}
