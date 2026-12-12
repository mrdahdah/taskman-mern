// SVG of the API gate chain, in the real order of services/api/src/app.ts, with each recorded attack stopped at its gate.
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Order follows app.ts: Server-Timing/readiness, request id, helmet(), cors(), body parsers (100 kb default), rate limiters,
// then the routers (authController lockout, protect, requirePermission, express-validator chains, controller, Mongoose).
export const GATES = [
  { id: 'edge', title: '0  Edge routing (Vercel)', sub: 'static files + SPA fallback; unknown paths answer 404', attacks: ['A8'] },
  { id: 'helmet', title: '1  helmet() + CORS + body limit', sub: 'security headers, exact-origin allow-list, JSON 100 kb', attacks: ['A6', 'A7'] },
  { id: 'rate', title: '2  Rate limit per IP', sub: 'authLimiter, sensitiveLimiter, apiLimiter (429)', attacks: [] },
  { id: 'lock', title: '3  Per-account login lockout', sub: 'utils/loginLockout.ts: 5 failures / 15 min (429)', attacks: ['A5'] },
  { id: 'jwt', title: '4  JWT + server session (protect)', sub: 'signature, algorithm and DB session checked (401/403)', attacks: ['A1', 'A2', 'A3', 'A9'] },
  { id: 'rbac', title: '5  RBAC requirePermission', sub: "'<area>:<action>' per workspace role (403)", attacks: [] },
  { id: 'valid', title: '6  express-validator / operator guards', sub: 'isString() on credentials rejects {"$ne":null}', attacks: ['A4'] },
  { id: 'ctrl', title: '7  Controller', sub: 'explicit field whitelist (no role/isAdmin from the body)', attacks: ['A10'] },
  { id: 'db', title: '8  MongoDB (Mongoose)', sub: 'queries always filtered by req.workspace._id', attacks: [] },
];

export const statusOf = a => {
  if (a.id === 'A7') return 'no ACAO';
  const m = /\b([1-5]\d\d)\b/.exec(a.actual);
  return m ? m[1] : 'n/a';
};

export function pipelineSvg(attacks) {
  const byId = Object.fromEntries(attacks.map(a => [a.id, a]));
  const W = 700, gx = 360, gw = 330, rowH = 28;
  let y = 8; const parts = []; const centers = [];
  GATES.forEach((g, i) => {
    const list = g.attacks.map(id => byId[id]).filter(Boolean);
    const h = Math.max(46, list.length * rowH + 12);
    const hit = list.length > 0;
    parts.push(`<rect x="${gx}" y="${y}" width="${gw}" height="${h}" rx="6" fill="${hit ? '#f4f3fc' : '#fafafa'}" stroke="#4f3fc7" stroke-width="${hit ? 2 : 1}"/>`);
    parts.push(`<text x="${gx + 10}" y="${y + 18}" font-size="11" font-weight="700" fill="#4f3fc7">${esc(g.title)}</text>`);
    parts.push(`<text x="${gx + 10}" y="${y + 33}" font-size="8.5" fill="#6b7280">${esc(g.sub)}</text>`);
    if (!hit && g.id !== 'db') parts.push(`<text x="${gx + gw - 8}" y="${y + 18}" font-size="8" fill="#9ca3af" text-anchor="end">no recorded attack stopped here</text>`);
    list.forEach((a, k) => {
      const ay = y + 8 + k * rowH + rowH / 2 - 2;
      const ok = a.pass;
      const col = ok ? '#c62828' : '#b7791f';
      parts.push(`<rect x="4" y="${ay - 11}" width="214" height="22" rx="4" fill="#fff" stroke="${col}"/>`);
      parts.push(`<text x="10" y="${ay + 4}" font-size="9" fill="#1f2430"><tspan font-weight="700">${a.id}</tspan> ${esc(a.name.length > 36 ? a.name.slice(0, 35) + '…' : a.name)}</text>`);
      parts.push(`<line x1="218" y1="${ay}" x2="${gx - 22}" y2="${ay}" stroke="${col}" stroke-width="2.2" marker-end="url(#ah)"/>`);
      parts.push(`<circle cx="${gx - 11}" cy="${ay}" r="9" fill="${col}"/><text x="${gx - 11}" y="${ay + 4}" font-size="11" fill="#fff" text-anchor="middle" font-weight="700">${ok ? '✕' : '!'}</text>`);
      parts.push(`<text x="${gx + gw - 8}" y="${ay + 4}" font-size="9.5" font-weight="700" fill="${col}" text-anchor="end">${ok ? 'BLOCKED' : 'NOT BLOCKED'}  ${esc(statusOf(a))}</text>`);
    });
    centers.push([y, h]);
    y += h + 16;
  });
  // legitimate path: green arrows between gates
  for (let i = 0; i < centers.length - 1; i++) {
    const y1 = centers[i][0] + centers[i][1], y2 = centers[i + 1][0];
    parts.push(`<line x1="${gx + gw / 2}" y1="${y1}" x2="${gx + gw / 2}" y2="${y2 - 1}" stroke="#1b7f3b" stroke-width="2" marker-end="url(#ag)"/>`);
  }
  parts.push(`<text x="${gx + gw / 2 + 6}" y="${centers[0][0] - 1}" font-size="0"></text>`);
  const H = y;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Segoe UI, Arial, sans-serif">
<defs><marker id="ah" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#c62828"/></marker>
<marker id="ag" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#1b7f3b"/></marker></defs>
<text x="4" y="${H - 2}" font-size="8.5" fill="#6b7280">Green arrows: a legitimate request passing every gate. Red arrows: recorded attacks, stopped at the gate shown with the HTTP status measured.</text>
${parts.join('\n')}</svg>`.replace(`<text x="4" y="${H - 2}"`, `<text x="4" y="${H + 12}"`).replace(`viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"`, `viewBox="0 0 ${W} ${H + 18}" width="${W}" height="${H + 18}"`);
}
