import {
  getSql,
  ensureSchema,
  verifyPassword,
  createSession,
  makeSessionCookie,
  json,
  handleDbError,
} from '../_db.js';

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!email || !password) {
      return json({ error: 'من فضلك اكتب البريد الإلكتروني وكلمة المرور.' }, 400);
    }

    await ensureSchema();
    const sql = getSql();

    const rows = await sql`
      SELECT id, name, email, password_hash, created_at
      FROM users
      WHERE email = ${email}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row || !verifyPassword(password, row.password_hash)) {
      return json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' }, 401);
    }

    const token = await createSession(row.id);
    const user = { id: row.id, name: row.name, email: row.email, created_at: row.created_at };

    return json({ user }, 200, {
      'Set-Cookie': makeSessionCookie(token, request),
    });
  } catch (err) {
    return handleDbError(err);
  }
}
