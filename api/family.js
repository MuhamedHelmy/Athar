import crypto from 'node:crypto';
import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    await ensureSchema();
    const sql = getSql();
    const today = new Date().toISOString().slice(0, 10);

    const groups = await sql`
      SELECT g.code, g.name, g.created_by
      FROM family_members m
      JOIN family_groups g ON g.code = m.group_code
      WHERE m.user_id = ${user.id}
      ORDER BY m.joined_at ASC
    `;

    const result = [];
    for (const g of groups) {
      const members = await sql`
        SELECT
          u.id,
          u.name,
          COALESCE(SUM(COALESCE((d.state->>'_pts')::int, 0)), 0)::int AS total_pts,
          COALESCE(MAX(CASE WHEN d.deed_date = ${today}::date THEN COALESCE((d.state->>'_pts')::int, 0) ELSE 0 END), 0)::int AS today_pts
        FROM family_members m
        JOIN users u ON u.id = m.user_id
        LEFT JOIN daily_deeds d ON d.user_id = u.id
        WHERE m.group_code = ${g.code}
        GROUP BY u.id, u.name
        ORDER BY total_pts DESC, u.id ASC
      `;
      result.push({ ...g, members });
    }

    // Ensure user has a permanent personal referral code & compute Sadaqah Jariyah ripple stats
    const uRows = await sql`SELECT referral_code FROM users WHERE id = ${user.id} LIMIT 1`;
    let myRefCode = uRows[0]?.referral_code || '';
    if (!myRefCode) {
      myRefCode = 'ATH-' + crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 5);
      await sql`UPDATE users SET referral_code = ${myRefCode} WHERE id = ${user.id} AND referral_code IS NULL`;
    }

    const refStatsRows = await sql`
      WITH RECURSIVE chain AS (
        SELECT id, 1 AS depth FROM users WHERE referred_by = ${user.id}
        UNION ALL
        SELECT u.id, c.depth + 1
        FROM users u
        JOIN chain c ON u.referred_by = c.id
        WHERE c.depth < 5
      )
      SELECT
        (SELECT COUNT(*)::int FROM chain WHERE depth = 1) AS direct_count,
        (SELECT COUNT(*)::int FROM chain) AS chain_count,
        COALESCE((
          SELECT COUNT(*)::int FROM daily_deeds d
          WHERE d.user_id IN (SELECT id FROM chain)
            AND COALESCE((d.state->>'_pts')::int, 0) > 0
        ), 0) AS chain_days,
        COALESCE((
          SELECT SUM(COALESCE((d.state->>'_pts')::int, 0))::int FROM daily_deeds d
          WHERE d.user_id IN (SELECT id FROM chain)
        ), 0) AS chain_pts
    `;
    const rs = refStatsRows[0] || {};

    return json({
      groups: result,
      referral: {
        code: myRefCode,
        directCount: Number(rs.direct_count || 0),
        chainCount: Number(rs.chain_count || 0),
        chainDays: Number(rs.chain_days || 0),
        chainPts: Number(rs.chain_pts || 0),
      },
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
    const action = body.action;

    await ensureSchema();
    const sql = getSql();

    if (action === 'create') {
      const name = String(body.name || '').trim();
      if (name.length < 2 || name.length > 50) {
        return json({ error: 'اكتب اسم المجموعة (من حرفين إلى ٥٠ حرف).' }, 400);
      }
      const code = crypto.randomBytes(3).toString('hex').toUpperCase();
      await sql`INSERT INTO family_groups (code, name, created_by) VALUES (${code}, ${name}, ${user.id})`;
      await sql`INSERT INTO family_members (group_code, user_id) VALUES (${code}, ${user.id}) ON CONFLICT DO NOTHING`;
      return json({ ok: true, code, name }, 201);
    }

    if (action === 'join') {
      const code = String(body.code || '').trim().toUpperCase();
      if (code.length < 4 || code.length > 12) {
        return json({ error: 'كود الدعوة غير صحيح.' }, 400);
      }
      const found = await sql`SELECT code, name FROM family_groups WHERE code = ${code} LIMIT 1`;
      if (found.length === 0) {
        return json({ error: 'لم يتم العثور على مجموعة بهذا الكود.' }, 404);
      }
      await sql`INSERT INTO family_members (group_code, user_id) VALUES (${code}, ${user.id}) ON CONFLICT DO NOTHING`;
      return json({ ok: true, code, name: found[0].name }, 200);
    }

    if (action === 'leave') {
      const code = String(body.code || '').trim().toUpperCase();
      await sql`DELETE FROM family_members WHERE group_code = ${code} AND user_id = ${user.id}`;
      return json({ ok: true }, 200);
    }

    return json({ error: 'عملية غير معروفة' }, 400);
  } catch (err) {
    return handleDbError(err);
  }
}
