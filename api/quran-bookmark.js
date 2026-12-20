import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ page: null }, 200);

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
      SELECT page, updated_at FROM quran_bookmarks WHERE user_id = ${user.id} LIMIT 1
    `;
    return json({ page: rows[0]?.page || null });
  } catch (err) {
    if (err && err.code === 'DATABASE_NOT_CONFIGURED') return json({ page: null }, 200);
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const body = await request.json().catch(() => ({}));
    const page = Number(body.page);
    if (!Number.isInteger(page) || page < 1 || page > 604) {
      return json({ error: 'رقم الصفحة لازم يكون بين ١ و٦٠٤' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    await sql`
      INSERT INTO quran_bookmarks (user_id, page, updated_at)
      VALUES (${user.id}, ${page}, NOW())
      ON CONFLICT (user_id)
      DO UPDATE SET page = EXCLUDED.page, updated_at = NOW()
    `;
    return json({ ok: true, page });
  } catch (err) {
    return handleDbError(err);
  }
}
