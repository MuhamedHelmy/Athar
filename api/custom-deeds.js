import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

const VALID_CATS = new Set(['salah', 'dhikr', 'quran', 'akhlaq']);

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    await ensureSchema();
    const sql = getSql();
    const rows = await sql`
      SELECT id, title, description, category, pts, created_at
      FROM custom_deeds
      WHERE user_id = ${user.id}
      ORDER BY id ASC
    `;
    return json({ deeds: rows });
  } catch (err) {
    return handleDbError(err);
  }
}

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const body = await request.json().catch(() => ({}));
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim();
    const category = VALID_CATS.has(body.category) ? body.category : 'akhlaq';
    const pts = Math.max(5, Math.min(30, Math.round(Number(body.pts || 15))));

    if (title.length < 2 || title.length > 80) {
      return json({ error: 'من فضلك اكتب اسم العمل (من حرفين إلى ٨٠ حرف).' }, 400);
    }
    if (description.length > 500) {
      return json({ error: 'الوصف طويل جداً (الحد الأقصى ٥٠٠ حرف).' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    const inserted = await sql`
      INSERT INTO custom_deeds (user_id, title, description, category, pts)
      VALUES (${user.id}, ${title}, ${description}, ${category}, ${pts})
      RETURNING id, title, description, category, pts, created_at
    `;
    return json({ deed: inserted[0] }, 201);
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
      return json({ error: 'معرّف العمل غير صحيح' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    await sql`DELETE FROM custom_deeds WHERE id = ${id} AND user_id = ${user.id}`;
    return json({ ok: true });
  } catch (err) {
    return handleDbError(err);
  }
}
