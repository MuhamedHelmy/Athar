import { ensureSchema, getSql, getSessionUser, readBody, sendJson } from './_db.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  try {
    await ensureSchema();
    const sql = getSql();
    const body = await readBody(req);
    const visitorId = String(body.visitorId || '').trim().slice(0, 64);
    const page = String(body.page || '/').trim().slice(0, 60);
    if (!visitorId) return sendJson(res, 200, { ok: true });

    const user = await getSessionUser(req).catch(() => null);
    if (user) {
      await sql`
        INSERT INTO site_visits (visitor_id, user_id, is_guest, first_seen, last_seen, last_page)
        VALUES (${visitorId}, ${user.id}, FALSE, NOW(), NOW(), ${page})
        ON CONFLICT (visitor_id) DO UPDATE SET
          user_id = ${user.id},
          is_guest = FALSE,
          last_seen = NOW(),
          last_page = ${page}
      `;
      await sql`UPDATE users SET last_seen_at = NOW() WHERE id = ${user.id}`;
    } else {
      await sql`
        INSERT INTO site_visits (visitor_id, user_id, is_guest, first_seen, last_seen, last_page)
        VALUES (${visitorId}, NULL, TRUE, NOW(), NOW(), ${page})
        ON CONFLICT (visitor_id) DO UPDATE SET
          last_seen = NOW(),
          last_page = ${page}
      `;
    }
    return sendJson(res, 200, { ok: true });
  } catch {
    return sendJson(res, 200, { ok: false });
  }
}
