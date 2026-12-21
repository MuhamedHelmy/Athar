import crypto from 'node:crypto';
import { ensureSchema, getSql, parseCookies, readBody, sendJson } from './_db.js';

const ADMIN_COOKIE = 'athar_admin';

function getAdminCreds() {
  return {
    username: process.env.ADMIN_USERNAME || 'athar_admin',
    password: process.env.ADMIN_PASSWORD || 'Athar@2026#',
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

function setAdminCookie(res, token) {
  const parts = [
    `${ADMIN_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${token ? 86400 : 0}`,
  ];
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export default async function handler(req, res) {
  try {
    if (req.method === 'POST') {
      const body = await readBody(req);
      if (body.action === 'logout') {
        setAdminCookie(res, '');
        return sendJson(res, 200, { ok: true });
      }
      if (body.action === 'login') {
        const creds = getAdminCreds();
        const uOk = safeEqualStr(String(body.username || '').trim(), creds.username);
        const pOk = safeEqualStr(String(body.password || ''), creds.password);
        if (!uOk || !pOk) {
          return sendJson(res, 401, { error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
        }
        const token = signToken(creds.username);
        setAdminCookie(res, token);
        return sendJson(res, 200, { ok: true, admin: creds.username });
      }
      return sendJson(res, 400, { error: 'طلب غير صالح' });
    }

    if (req.method === 'GET') {
      const cookies = parseCookies(req);
      const session = verifyToken(cookies[ADMIN_COOKIE]);
      if (!session) return sendJson(res, 401, { error: 'غير مصرّح' });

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
            (SELECT COUNT(*)::int FROM daily_deeds d WHERE d.user_id = u.id) AS active_days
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
      ]);

      return sendJson(res, 200, {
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
      });
    }

    return sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('admin api error:', err);
    return sendJson(res, 500, { error: 'حدث خطأ في السيرفر' });
  }
}
