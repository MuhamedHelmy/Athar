import { ensureSchema, getSql, getSessionUser, json, handleDbError } from '../_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    return json({ user });
  } catch (err) {
    if (err && err.code === 'DATABASE_NOT_CONFIGURED') {
      return json({ user: null, dbConfigured: false }, 200);
    }
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim().slice(0, 60);
    if (name.length < 2) return json({ error: 'الاسم قصير جداً' }, 400);
    await ensureSchema();
    const sql = getSql();
    await sql`UPDATE users SET name = ${name} WHERE id = ${user.id}`;
    return json({ ok: true, user: { ...user, name } });
  } catch (err) {
    return handleDbError(err);
  }
}
