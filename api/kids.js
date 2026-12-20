import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
      SELECT
        k.id, k.name, k.age, k.emoji, k.color, k.created_at,
        COALESCE(SUM(p.stars), 0)::int AS total_stars
      FROM kids k
      LEFT JOIN kid_daily_progress p ON p.kid_id = k.id
      WHERE k.user_id = ${user.id}
      GROUP BY k.id
      ORDER BY k.id ASC
    `;
    return json({ kids: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    const age = Number(body.age);
    const emoji = String(body.emoji || '🦁').slice(0, 8);
    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? body.color : '#ffb547';

    if (name.length < 2 || name.length > 40) {
      return json({ error: 'من فضلك اكتب اسم الطفل (حرفين على الأقل).' }, 400);
    }
    if (!Number.isInteger(age) || age < 3 || age > 15) {
      return json({ error: 'عمر الطفل لازم يكون بين ٣ و١٥ سنة.' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    const inserted = await sql`
      INSERT INTO kids (user_id, name, age, emoji, color)
      VALUES (${user.id}, ${name}, ${age}, ${emoji}, ${color})
      RETURNING id, name, age, emoji, color, created_at
    `;
    return json({ kid: { ...inserted[0], total_stars: 0 } }, 201);
  } catch (err) {
    return handleDbError(err);
  }
}

export async function DELETE(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const url = new URL(request.url);
    const id = Number(url.searchParams.get('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return json({ error: 'معرّف الطفل غير صحيح' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    await sql`DELETE FROM kids WHERE id = ${id} AND user_id = ${user.id}`;
    return json({ ok: true });
  } catch (err) {
    return handleDbError(err);
  }
}
