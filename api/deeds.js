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
      SELECT state FROM daily_deeds
      WHERE user_id = ${user.id} AND deed_date = ${deedDate}
      LIMIT 1
    `;
    return json({ state: rows[0]?.state || null });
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
