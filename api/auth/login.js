import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import {
  getSql,
  ensureSchema,
  verifyPassword,
  hashPassword,
  createSession,
  makeSessionCookie,
  json,
  handleDbError,
} from '../_db.js';

function hashResetCode(email, code) {
  return crypto.createHash('sha256').update(`${email}:${code}`).digest('hex');
}

async function sendResetEmail({ to, name, code }) {
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  const resendKey = (process.env.RESEND_API_KEY || '').trim();

  const subject = 'كود استعادة كلمة المرور — الباقيات الصالحات (أثر)';
  const html = `
    <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#071712;color:#f5f1e6;padding:28px;border-radius:16px;max-width:480px;margin:auto;border:1px solid rgba(232,199,122,0.3)">
      <h2 style="color:#e8c77a;margin:0 0 12px">🌙 الباقيات الصالحات — أثر</h2>
      <p style="margin:0 0 14px;line-height:1.8">السلام عليكم يا <b>${String(name || '').replace(/[<>&"]/g, '')}</b>،</p>
      <p style="margin:0 0 18px;line-height:1.8;color:#d6dfd9">استخدم الكود التالي لتعيين كلمة مرور جديدة لحسابك (صالح لمدة <b>١٥ دقيقة</b>):</p>
      <div style="text-align:center;background:rgba(232,199,122,0.12);border:1px dashed #e8c77a;border-radius:12px;padding:16px;margin:0 0 18px">
        <span style="font-size:32px;letter-spacing:8px;font-weight:bold;color:#e8c77a;font-family:monospace">${code}</span>
      </div>
      <p style="margin:0;font-size:12px;color:#93a89d">إذا لم تطلب تغيير كلمة المرور، يمكنك تجاهل هذه الرسالة بأمان.</p>
    </div>
  `;

  if (smtpUser && smtpPass) {
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: smtpUser, pass: smtpPass },
    });
    await transporter.sendMail({
      from: `"الباقيات الصالحات — أثر" <${smtpUser}>`,
      to,
      subject,
      html,
    });
    return true;
  }

  if (resendKey) {
    const from = (process.env.RESEND_FROM || 'Athar <onboarding@resend.dev>').trim();
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, html }),
    });
    if (!r.ok) {
      const errTxt = await r.text().catch(() => '');
      throw new Error(`RESEND_FAILED: ${errTxt}`);
    }
    return true;
  }

  return false;
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body.action || '').trim();
    const email = String(body.email || '').trim().toLowerCase();

    await ensureSchema();
    const sql = getSql();

    // 1) Forgot Password — Step 1: check Neon & email 6-digit OTP
    if (action === 'forgot_request') {
      if (!email || !email.includes('@')) {
        return json({ error: 'من فضلك اكتب بريد إلكتروني صحيح.' }, 400);
      }
      const rows = await sql`SELECT id, name, email FROM users WHERE email = ${email} LIMIT 1`;
      const userRow = rows[0];
      if (!userRow) {
        return json({ error: 'هذا البريد الإلكتروني غير مسجّل لدينا.' }, 404);
      }

      const recent = await sql`
        SELECT created_at FROM password_resets
        WHERE email = ${email} AND created_at > NOW() - INTERVAL '45 seconds'
        LIMIT 1
      `;
      if (recent[0]) {
        return json({ error: 'تم إرسال كود بالفعل منذ لحظات، انتظر ٤٥ ثانية قبل طلب كود جديد.' }, 429);
      }

      const code = String(crypto.randomInt(100000, 999999));
      const codeHash = hashResetCode(email, code);

      let sent = false;
      try {
        sent = await sendResetEmail({ to: userRow.email, name: userRow.name, code });
      } catch (mailErr) {
        console.error('[athar-mail]', mailErr);
        return json({ error: 'تعذر إرسال رسالة الكود حالياً، تأكد من إعدادات البريد (SMTP) أو جرّب تاني.' }, 502);
      }

      if (!sent) {
        return json({
          error: 'خدمة إرسال البريد غير مفعّلة بعد على السيرفر. أضف SMTP_USER و SMTP_PASS في إعدادات Vercel لتفعيل الإرسال المجاني عبر Gmail.',
        }, 503);
      }

      await sql`
        INSERT INTO password_resets (email, code_hash, expires_at, attempts, created_at)
        VALUES (${email}, ${codeHash}, NOW() + INTERVAL '15 minutes', 0, NOW())
        ON CONFLICT (email) DO UPDATE SET
          code_hash = EXCLUDED.code_hash,
          expires_at = EXCLUDED.expires_at,
          attempts = 0,
          created_at = NOW()
      `;

      return json({
        ok: true,
        message: 'تم إرسال كود استعادة مكوّن من ٦ أرقام إلى بريدك الإلكتروني (صالح لمدة ١٥ دقيقة). راجع البريد الوارد أو الرسائل غير المرغوب فيها (Spam).',
      });
    }

    // 2) Forgot Password — Step 2: verify 6-digit OTP & set new password + auto-login
    if (action === 'forgot_verify') {
      const code = String(body.code || '').replace(/\s+/g, '');
      const newPassword = String(body.newPassword || '');
      if (!email || !email.includes('@')) {
        return json({ error: 'البريد الإلكتروني غير صحيح.' }, 400);
      }
      if (!/^\d{6}$/.test(code)) {
        return json({ error: 'من فضلك اكتب الكود المكوّن من ٦ أرقام.' }, 400);
      }
      if (newPassword.length < 6 || newPassword.length > 100) {
        return json({ error: 'كلمة المرور الجديدة لازم تكون بين ٦ و١٠٠ حرف.' }, 400);
      }

      const resets = await sql`
        SELECT code_hash, expires_at, attempts
        FROM password_resets
        WHERE email = ${email}
        LIMIT 1
      `;
      const rec = resets[0];
      if (!rec || new Date(rec.expires_at).getTime() < Date.now()) {
        return json({ error: 'الكود غير صالح أو انتهت صلاحيته. اطلب كود جديد.' }, 400);
      }
      if (Number(rec.attempts || 0) >= 5) {
        await sql`DELETE FROM password_resets WHERE email = ${email}`;
        return json({ error: 'تجاوزت عدد المحاولات المسموحة. اطلب كود جديد.' }, 429);
      }

      const expected = Buffer.from(rec.code_hash, 'hex');
      const actual = Buffer.from(hashResetCode(email, code), 'hex');
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
        await sql`UPDATE password_resets SET attempts = attempts + 1 WHERE email = ${email}`;
        return json({ error: 'الكود غير صحيح، تأكد من الأرقام وجرّب تاني.' }, 400);
      }

      const nextHash = hashPassword(newPassword);
      const updated = await sql`
        UPDATE users SET password_hash = ${nextHash}
        WHERE email = ${email}
        RETURNING id, name, email, created_at
      `;
      await sql`DELETE FROM password_resets WHERE email = ${email}`;

      const row = updated[0];
      if (!row) return json({ error: 'الحساب غير موجود.' }, 404);

      const token = await createSession(row.id);
      const user = { id: row.id, name: row.name, email: row.email, created_at: row.created_at };
      return json({ ok: true, user }, 200, {
        'Set-Cookie': makeSessionCookie(token, request),
      });
    }

    // 3) Standard Login
    const password = String(body.password || '');
    if (!email || !password) {
      return json({ error: 'من فضلك اكتب البريد الإلكتروني وكلمة المرور.' }, 400);
    }

    const rows = await sql`
      SELECT id, name, email, password_hash, created_at
      FROM users
      WHERE email = ${email}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row || !verifyPassword(password, row.password_hash)) {
      return json({ error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.' }, 401);
    }

    const token = await createSession(row.id);
    const user = { id: row.id, name: row.name, email: row.email, created_at: row.created_at };

    return json({ user }, 200, {
      'Set-Cookie': makeSessionCookie(token, request),
    });
  } catch (err) {
    return handleDbError(err);
  }
}
