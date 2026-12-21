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
    await ensureSchema();
    const sql = getSql();

    // Save user preferences (adhanEnabled, timeFmt) in Neon
    if (body.prefs && typeof body.prefs === 'object') {
      const cur = (user.prefs && typeof user.prefs === 'object') ? user.prefs : {};
      const next = { ...cur };
      if (typeof body.prefs.adhanEnabled === 'boolean') next.adhanEnabled = body.prefs.adhanEnabled;
      if (body.prefs.timeFmt === '12' || body.prefs.timeFmt === '24') next.timeFmt = body.prefs.timeFmt;
      await sql`UPDATE users SET prefs = ${JSON.stringify(next)}::jsonb WHERE id = ${user.id}`;
      return json({ ok: true, prefs: next });
    }

    const name = String(body.name || '').trim().slice(0, 60);
    if (name.length < 2) return json({ error: 'الاسم قصير جداً' }, 400);
    await sql`UPDATE users SET name = ${name} WHERE id = ${user.id}`;
    return json({ ok: true, user: { ...user, name } });
  } catch (err) {
    return handleDbError(err);
  }
}
