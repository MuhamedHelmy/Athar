import crypto from 'node:crypto';
import { ensureSchema, getSql, getSessionUser, parseCookies, isSecureRequest, json, handleDbError } from './_db.js';

const ADMIN_COOKIE = 'athar_admin';

function getAdminCreds() {
  return {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || 'helmy',
  };
}

function getSigningSecret() {
  return process.env.ADMIN_SECRET || process.env.DATABASE_URL || 'athar-admin-fallback-secret';
}

function signToken(username) {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: username, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function makeAdminCookie(token, request) {
  const secure = isSecureRequest(request) ? '; Secure' : '';
  const maxAge = token ? 86400 : 0;
  return `${ADMIN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));

    // Lightweight anonymous/logged-in visit ping (merged here to stay within Hobby 12-function limit)
    if (body.action === 'ping') {
      try {
        await ensureSchema();
        const sql = getSql();
        const visitorId = String(body.visitorId || '').trim().slice(0, 64);
        const page = String(body.page || '/').trim().slice(0, 60);
        if (!visitorId) return json({ ok: true });
        const user = await getSessionUser(request).catch(() => null);
        if (user) {
          await sql`
            INSERT INTO site_visits (visitor_id, user_id, is_guest, first_seen, last_seen, last_page)
            VALUES (${visitorId}, ${user.id}, FALSE, NOW(), NOW(), ${page})
            ON CONFLICT (visitor_id) DO UPDATE SET
              user_id = ${user.id},
              is_guest = FALSE,
              last_seen = NOW(),
              last_page = ${page}
          `;
          await sql`UPDATE users SET last_seen_at = NOW() WHERE id = ${user.id}`;
        } else {
          await sql`
            INSERT INTO site_visits (visitor_id, user_id, is_guest, first_seen, last_seen, last_page)
            VALUES (${visitorId}, NULL, TRUE, NOW(), NOW(), ${page})
            ON CONFLICT (visitor_id) DO UPDATE SET
              user_id = NULL,
              is_guest = TRUE,
              last_seen = NOW(),
              last_page = ${page}
          `;
        }
        return json({ ok: true });
      } catch {
        return json({ ok: false });
      }
    }

    if (body.action === 'feedback') {
      const email = String(body.email || '').trim().slice(0, 120);
      const message = String(body.message || '').trim().slice(0, 1500);
      const type = ['bug', 'suggestion', 'other'].includes(body.type) ? body.type : 'suggestion';
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: 'من فضلك اكتب بريد إلكتروني صحيح' }, 400);
      }
      if (message.length < 4) {
        return json({ error: 'من فضلك اكتب تفاصيل المشكلة أو الاقتراح' }, 400);
      }
      await ensureSchema();
      const sql = getSql();
      const user = await getSessionUser(request).catch(() => null);
      await sql`
        INSERT INTO feedback_messages (user_id, type, email, message)
        VALUES (${user ? user.id : null}, ${type}, ${email}, ${message})
      `;

      const typeLabel = type === 'bug' ? 'مشكلة في الموقع' : type === 'suggestion' ? 'اقتراح إضافة جديدة' : 'ملاحظة عامة';
      const targetEmail = process.env.FEEDBACK_TO_EMAIL || 'mohamedhelmy23796@gmail.com';
      try {
        if (process.env.RESEND_API_KEY) {
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: 'Athar Feedback <onboarding@resend.dev>',
              to: [targetEmail],
              reply_to: email,
              subject: `[أثر] ${typeLabel} من ${email}`,
              text: `النوع: ${typeLabel}\nالبريد: ${email}\nالمستخدم: ${user ? user.name : 'زائر'}\n\nالرسالة:\n${message}`,
            }),
          });
        } else {
          await fetch(`https://formsubmit.co/ajax/${encodeURIComponent(targetEmail)}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              'Origin': 'https://athar-green.vercel.app',
              'Referer': 'https://athar-green.vercel.app/',
            },
            body: JSON.stringify({
              _subject: `[أثر] ${typeLabel} من ${email}`,
              _replyto: email,
              النوع: typeLabel,
              البريد: email,
              المستخدم: user ? user.name : 'زائر',
              الرسالة: message,
            }),
          });
        }
      } catch (mailErr) {
        console.error('[feedback-mail]', mailErr);
      }

      return json({ ok: true });
    }

    if (body.action === 'logout') {
      return json({ ok: true }, 200, { 'Set-Cookie': makeAdminCookie('', request) });
    }

    if (body.action === 'login') {
      const creds = getAdminCreds();
      const uOk = safeEqualStr(String(body.username || '').trim(), creds.username);
      const pOk = safeEqualStr(String(body.password || ''), creds.password);
      if (!uOk || !pOk) {
        return json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' }, 401);
      }
      const token = signToken(creds.username);
      return json({ ok: true, admin: creds.username }, 200, {
        'Set-Cookie': makeAdminCookie(token, request),
      });
    }

    return json({ error: 'طلب غير صالح' }, 400);
  } catch (err) {
    return handleDbError(err);
  }
}

export async function GET(request) {
  try {
    const cookies = parseCookies(request);
    const session = verifyToken(cookies[ADMIN_COOKIE]);
    if (!session) return json({ error: 'غير مصرّح' }, 401);

    await ensureSchema();
    const sql = getSql();

    const [
      onlineRows,
      userCounts,
      guestCounts,
      kidsCount,
      famCount,
      recentUsers,
      dailyVisits,
      feedbackList,
    ] = await Promise.all([
      sql`
        SELECT
          COUNT(*) FILTER (WHERE last_seen >= NOW() - INTERVAL '5 minutes')::int AS online_total,
          COUNT(*) FILTER (WHERE last_seen >= NOW() - INTERVAL '5 minutes' AND is_guest = FALSE)::int AS online_users,
          COUNT(*) FILTER (WHERE last_seen >= NOW() - INTERVAL '5 minutes' AND is_guest = TRUE)::int AS online_guests
        FROM site_visits
      `,
      sql`
        SELECT
          COUNT(*)::int AS total_users,
          COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::int AS new_today,
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '7 days')::int AS new_7d,
          COUNT(*) FILTER (WHERE COALESCE(last_seen_at, created_at) >= CURRENT_DATE)::int AS active_today
        FROM users
      `,
      sql`
        SELECT
          COUNT(*) FILTER (WHERE is_guest = TRUE)::int AS total_guests,
          COUNT(*) FILTER (WHERE is_guest = TRUE AND last_seen >= CURRENT_DATE)::int AS guests_today,
          COUNT(*) FILTER (WHERE is_guest = FALSE AND last_seen >= CURRENT_DATE)::int AS logged_visits_today
        FROM site_visits
      `,
      sql`SELECT COUNT(*)::int AS c FROM kids`,
      sql`SELECT COUNT(*)::int AS c FROM family_groups`,
      sql`
        SELECT
          u.id,
          u.name,
          u.email,
          u.created_at,
          GREATEST(
            COALESCE(u.last_seen_at, u.created_at),
            COALESCE((SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id), u.created_at),
            COALESCE((SELECT MAX(d.updated_at) FROM daily_deeds d WHERE d.user_id = u.id), u.created_at)
          ) AS last_active,
          (SELECT COUNT(*)::int FROM daily_deeds d WHERE d.user_id = u.id) AS active_days,
          (SELECT COUNT(*)::int FROM kids k WHERE k.user_id = u.id) AS kids_count,
          EXISTS (
            SELECT 1 FROM daily_deeds d
            WHERE d.user_id = u.id AND d.state::text <> '{}'
          ) AS has_user_progress,
          EXISTS (
            SELECT 1 FROM kid_daily_progress kp
            JOIN kids k ON k.id = kp.kid_id
            WHERE k.user_id = u.id AND (kp.stars > 0 OR kp.state::text <> '{}')
          ) AS has_kids_progress
        FROM users u
        ORDER BY last_active DESC
        LIMIT 50
      `,
      sql`
        SELECT
          TO_CHAR(last_seen::date, 'YYYY-MM-DD') AS day,
          COUNT(*) FILTER (WHERE is_guest = FALSE)::int AS users_count,
          COUNT(*) FILTER (WHERE is_guest = TRUE)::int AS guests_count
        FROM site_visits
        WHERE last_seen >= CURRENT_DATE - INTERVAL '6 days'
        GROUP BY last_seen::date
        ORDER BY last_seen::date DESC
      `,
      sql`
        SELECT id, type, email, message, created_at
        FROM feedback_messages
        ORDER BY created_at DESC
        LIMIT 30
      `,
    ]);

    return json({
      admin: session.u,
      stats: {
        onlineTotal: onlineRows[0]?.online_total || 0,
        onlineUsers: onlineRows[0]?.online_users || 0,
        onlineGuests: onlineRows[0]?.online_guests || 0,
        totalUsers: userCounts[0]?.total_users || 0,
        newToday: userCounts[0]?.new_today || 0,
        new7d: userCounts[0]?.new_7d || 0,
        activeToday: Math.max(userCounts[0]?.active_today || 0, guestCounts[0]?.logged_visits_today || 0),
        totalGuests: guestCounts[0]?.total_guests || 0,
        guestsToday: guestCounts[0]?.guests_today || 0,
        totalKids: kidsCount[0]?.c || 0,
        totalFamilyGroups: famCount[0]?.c || 0,
      },
      recentUsers,
      dailyVisits,
      feedbackList,
    });
  } catch (err) {
    return handleDbError(err);
  }
}
