import { getSql, ensureSchema, getSessionUser, json, handleDbError } from './_db.js';

export async function POST(request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return json({ error: 'يجب تسجيل الدخول أولاً' }, 401);

    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    if (name.length < 2 || name.length > 80) {
      return json({ error: 'من فضلك اكتب اسم صحيح (حرفين على الأقل).' }, 400);
    }

    await ensureSchema();
    const sql = getSql();
    const updated = await sql`
      UPDATE users SET name = ${name} WHERE id = ${user.id}
      RETURNING id, name, email
    `;
    return json({ user: updated[0] });
  } catch (err) {
    return handleDbError(err);
  }
}
