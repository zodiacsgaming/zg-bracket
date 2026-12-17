/*
  /t/<id> — the player link for one tournament.

  Why this exists: the app routes on the hash (/#<id>), and a hash is never
  sent to the server, so nothing could tell Facebook, Messenger or Discord
  which bracket a link pointed at — every preview read the same site title.
  Those crawlers also do not run JavaScript, so setting document.title in the
  page is useless to them.

  This serves the ordinary player page but rewrites the title and the Open
  Graph tags from the tournament's own name, read from D1. The page itself
  picks the id out of the path and opens that bracket.
*/

/* Replaced at build time with the site's own name. */
const SITE_TITLE = "CGS3 Tournament Bracket";

export async function onRequest(context) {
  const { params, env, request } = context;
  const id = String(params.id || '').slice(0, 64);
  const url = new URL(request.url);

  /* The player page, exactly as it is published. */
  const page = await env.ASSETS.fetch(new Request(new URL('/index.html', url.origin), request));
  const mark = (r, why) => { const out = new Response(r.body, r); out.headers.set('x-zg-preview', why); return out; };
  if (!env.DB) return mark(page, 'no-db');
  if (!id) return mark(page, 'no-id');

  let t = null, err = '';
  try {
    const row = await env.DB.prepare('SELECT body FROM state WHERE id = 1').first();
    if (row) {
      const all = JSON.parse(row.body).tournaments || {};
      t = all[id] || null;
    }
  } catch (e) { err = String(e && e.message || e).slice(0, 80); }
  if (!t || !t.name) return mark(page, err ? 'error:' + err : 'not-found:' + id);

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
  const out = new Response(rewritten.body, rewritten);
  out.headers.set('x-zg-preview', 'rewritten');
  return out;
}
