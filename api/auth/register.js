import {
  getSql,
  ensureSchema,
  hashPassword,
  createSession,
  makeSessionCookie,
  json,
  handleDbError,
} from '../_db.js';

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (name.length < 2 || name.length > 80) {
      return json({ error: 'من فضلك اكتب اسم صحيح (حرفين على الأقل).' }, 400);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return json({ error: 'البريد الإلكتروني غير صحيح.' }, 400);
    }
    if (password.length < 6) {
      return json({ error: 'كلمة المرور لازم تكون ٦ أحرف على الأقل.' }, 400);
    }

    await ensureSchema();
    const sql = getSql();

    const existing = await sql`SELECT id FROM users WHERE email = ${email} LIMIT 1`;
    if (existing.length > 0) {
      return json({ error: 'البريد الإلكتروني ده مسجل بالفعل. جرّب تسجيل الدخول.' }, 409);
    }

    const passwordHash = hashPassword(password);
    const inserted = await sql`
      INSERT INTO users (name, email, password_hash)
      VALUES (${name}, ${email}, ${passwordHash})
      RETURNING id, name, email, created_at
    `;
    const user = inserted[0];
    const token = await createSession(user.id);

    return json({ user }, 201, {
      'Set-Cookie': makeSessionCookie(token, request),
    });
  } catch (err) {
    return handleDbError(err);
  }
}
