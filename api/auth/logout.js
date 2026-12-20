import {
  getSql,
  ensureSchema,
  parseCookies,
  clearSessionCookie,
  json,
  handleDbError,
} from '../_db.js';

export async function POST(request) {
  try {
    const cookies = parseCookies(request);
    const token = cookies.athar_session;
    if (token && process.env.DATABASE_URL) {
      await ensureSchema();
      const sql = getSql();
      await sql`DELETE FROM sessions WHERE token = ${token}`;
    }
    return json({ ok: true }, 200, {
      'Set-Cookie': clearSessionCookie(request),
    });
  } catch (err) {
    return handleDbError(err);
  }
}
