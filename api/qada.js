import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ qada: null }, 200);

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
      SELECT fajr, dhuhr, asr, maghrib, isha, initial_total, updated_at
      FROM qada_prayers
      WHERE user_id = ${user.id}
      LIMIT 1
    `;
    return json({ qada: rows[0] || null });
  } catch (err) {
    if (err && err.code === 'DATABASE_NOT_CONFIGURED') return json({ qada: null }, 200);
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const body = await request.json().catch(() => ({}));
    const clamp = (v) => Math.max(0, Math.min(200000, Math.round(Number(v || 0))));
    const fajr = clamp(body.fajr);
    const dhuhr = clamp(body.dhuhr);
    const asr = clamp(body.asr);
    const maghrib = clamp(body.maghrib);
    const isha = clamp(body.isha);
    const initialTotal = Math.max(fajr + dhuhr + asr + maghrib + isha, clamp(body.initial_total));

    await ensureSchema();
    const sql = getSql();
    await sql`
      INSERT INTO qada_prayers (user_id, fajr, dhuhr, asr, maghrib, isha, initial_total, updated_at)
      VALUES (${user.id}, ${fajr}, ${dhuhr}, ${asr}, ${maghrib}, ${isha}, ${initialTotal}, NOW())
      ON CONFLICT (user_id)
      DO UPDATE SET
        fajr = EXCLUDED.fajr,
        dhuhr = EXCLUDED.dhuhr,
        asr = EXCLUDED.asr,
        maghrib = EXCLUDED.maghrib,
        isha = EXCLUDED.isha,
        initial_total = EXCLUDED.initial_total,
        updated_at = NOW()
    `;
    return json({ ok: true });
  } catch (err) {
    return handleDbError(err);
  }
}
