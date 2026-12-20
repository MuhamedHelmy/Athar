import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

function getDateParam(request) {
  const url = new URL(request.url);
  const d = url.searchParams.get('date') || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return d;
}

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'غير مسجل الدخول' }, 401);

    const deedDate = getDateParam(request);
    if (!deedDate) return json({ error: 'تاريخ غير صحيح' }, 400);

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
      SELECT TO_CHAR(deed_date, 'YYYY-MM-DD') AS deed_date, state
      FROM daily_deeds
      WHERE user_id = ${user.id}
      ORDER BY deed_date DESC
      LIMIT 60
    `;
    const todayRow = rows.find((r) => r.deed_date === deedDate);
    return json({
      state: todayRow ? todayRow.state : {},
      history: rows.map((r) => ({ date: r.deed_date, state: r.state })),
    });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'غير مسجل الدخول' }, 401);

    const body = await request.json().catch(() => ({}));
    const deedDate = String(body.date || new Date().toISOString().slice(0, 10));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(deedDate)) {
      return json({ error: 'تاريخ غير صحيح' }, 400);
    }
    const state = body.state && typeof body.state === 'object' ? body.state : {};

    await ensureSchema();
    const sql = getSql();
    await sql`
      INSERT INTO daily_deeds (user_id, deed_date, state, updated_at)
      VALUES (${user.id}, ${deedDate}, ${JSON.stringify(state)}::jsonb, NOW())
      ON CONFLICT (user_id, deed_date)
      DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()
    `;
    return json({ ok: true });
  } catch (err) {
    return handleDbError(err);
  }
}
