import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const url = new URL(request.url);
    const kidId = Number(url.searchParams.get('kidId'));
    const deedDate = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
    if (!Number.isInteger(kidId) || kidId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(deedDate)) {
      return json({ error: 'بيانات غير صحيحة' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    const owned = await sql`SELECT id FROM kids WHERE id = ${kidId} AND user_id = ${user.id} LIMIT 1`;
    if (owned.length === 0) return json({ error: 'الطفل غير موجود' }, 404);

    const rows = await sql`
      SELECT TO_CHAR(deed_date, 'YYYY-MM-DD') AS deed_date, state, stars
      FROM kid_daily_progress
      WHERE kid_id = ${kidId}
      ORDER BY deed_date DESC
      LIMIT 30
    `;
    const todayRow = rows.find((r) => r.deed_date === deedDate);
    const prevStars = rows
      .filter((r) => r.deed_date !== deedDate)
      .reduce((a, r) => a + Number(r.stars || 0), 0);

    return json({
      state: todayRow ? todayRow.state : {},
      prevStars,
      history: rows.map((r) => ({ date: r.deed_date, stars: Number(r.stars || 0), doneCount: Number(r.state?._done || 0) })),
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const body = await request.json().catch(() => ({}));
    const kidId = Number(body.kidId);
    const deedDate = String(body.date || new Date().toISOString().slice(0, 10));
    const stars = Math.max(0, Math.min(500, Math.round(Number(body.stars || 0))));
    const state = body.state && typeof body.state === 'object' ? body.state : {};

    if (!Number.isInteger(kidId) || kidId <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(deedDate)) {
      return json({ error: 'بيانات غير صحيحة' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    const owned = await sql`SELECT id FROM kids WHERE id = ${kidId} AND user_id = ${user.id} LIMIT 1`;
    if (owned.length === 0) return json({ error: 'الطفل غير موجود' }, 404);

    await sql`
      INSERT INTO kid_daily_progress (kid_id, deed_date, state, stars, updated_at)
      VALUES (${kidId}, ${deedDate}, ${JSON.stringify(state)}::jsonb, ${stars}, NOW())
      ON CONFLICT (kid_id, deed_date)
      DO UPDATE SET state = EXCLUDED.state, stars = EXCLUDED.stars, updated_at = NOW()
    `;
    return json({ ok: true });
  } catch (err) {
    return handleDbError(err);
  }
}
