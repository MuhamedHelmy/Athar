import { ensureSchema, getSql, getSessionUser, verifyPassword, hashPassword, json, handleDbError } from '../_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ user: null });

    const url = new URL(request.url);
    if (url.searchParams.get('init') !== '1') {
      const sql = getSql();
      await sql`
        UPDATE users SET last_seen_at = NOW()
        WHERE id = ${user.id} AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '60 seconds')
      `.catch(() => {});
      return json({ user });
    }

    // Bundled startup payload: 1 API call instead of 5 (saves ~80% Vercel & Neon usage!)
    const dateParam = url.searchParams.get('date');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam || '')
      ? dateParam
      : new Date().toISOString().slice(0, 10);
    const visitorId = String(url.searchParams.get('vid') || '').trim().slice(0, 64);

    await ensureSchema();
    const sql = getSql();

    const queries = [
      sql`
        SELECT TO_CHAR(deed_date, 'YYYY-MM-DD') AS date, state
        FROM daily_deeds
        WHERE user_id = ${user.id}
          AND deed_date >= (${date}::date - INTERVAL '14 days')
        ORDER BY deed_date DESC
      `,
      sql`
        SELECT
          COALESCE(SUM(COALESCE((state->>'_pts')::int, 0)), 0)::int AS prev_pts,
          COALESCE(COUNT(*) FILTER (WHERE COALESCE((state->>'_pct')::int, 0) >= 70), 0)::int AS days_done
        FROM daily_deeds
        WHERE user_id = ${user.id}
          AND deed_date < ${date}::date
      `,
      sql`
        SELECT id, title, description, category, pts
        FROM custom_deeds
        WHERE user_id = ${user.id}
        ORDER BY id ASC
      `,
      sql`
        SELECT fajr, dhuhr, asr, maghrib, isha, initial_total, COALESCE(pin_code, '') AS pin_code, updated_at
        FROM qada_prayers
        WHERE user_id = ${user.id}
        LIMIT 1
      `,
      sql`UPDATE users SET last_seen_at = NOW() WHERE id = ${user.id}`,
    ];
    if (visitorId) {
      queries.push(sql`
        INSERT INTO site_visits (visitor_id, user_id, is_guest, first_seen, last_seen, last_page)
        VALUES (${visitorId}, ${user.id}, FALSE, NOW(), NOW(), '/')
        ON CONFLICT (visitor_id) DO UPDATE SET
          user_id = ${user.id},
          is_guest = FALSE,
          last_seen = NOW(),
          last_page = '/'
      `);
    }

    const [history, totals, customDeeds, qadaRows] = await Promise.all(queries);
    const todayRow = history.find((r) => r.date === date);
    const qRow = qadaRows[0] || null;
    const pinCode = qRow ? String(qRow.pin_code || '') : '';
    const hasQada = qRow && Number(qRow.initial_total || 0) > 0;

    return json({
      user,
      date,
      state: todayRow ? todayRow.state : {},
      history,
      prevTotalPts: Number(totals[0]?.prev_pts || 0),
      totalDaysDone: Number(totals[0]?.days_done || 0),
      customDeeds,
      qada: hasQada ? qRow : null,
      pinCode,
    });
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

    // Change password securely (requires verifying current password)
    if (body.action === 'change_password') {
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!currentPassword || newPassword.length < 6) {
        return json({ error: 'كلمة المرور الجديدة لازم تكون ٦ أحرف أو أكثر' }, 400);
      }
      if (newPassword.length > 100) {
        return json({ error: 'كلمة المرور طويلة جداً' }, 400);
      }
      const rows = await sql`SELECT password_hash FROM users WHERE id = ${user.id} LIMIT 1`;
      if (!rows[0] || !verifyPassword(currentPassword, rows[0].password_hash)) {
        return json({ error: 'كلمة المرور الحالية غير صحيحة' }, 400);
      }
      const nextHash = hashPassword(newPassword);
      await sql`UPDATE users SET password_hash = ${nextHash} WHERE id = ${user.id}`;
      return json({ ok: true });
    }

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
