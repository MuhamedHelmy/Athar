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
        const hasProgress = !!body.hasProgress;
        const ALLOWED_SECS = new Set(['deeds', 'tasbih', 'azkar', 'duas', 'stories', 'knowledge', 'guidance', 'quran']);
        const sec = ALLOWED_SECS.has(body.section) ? body.section : '';
        const secArr = sec ? JSON.stringify([sec]) : '[]';
        if (!visitorId) return json({ ok: true });
        const user = await getSessionUser(request);
        if (user) {
          await sql`
            INSERT INTO site_visits (visitor_id, user_id, is_guest, has_progress, used_sections, first_seen, last_seen, last_page)
            VALUES (${visitorId}, ${user.id}, FALSE, ${hasProgress}, ${secArr}::jsonb, NOW(), NOW(), ${page})
            ON CONFLICT (visitor_id) DO UPDATE SET
              user_id = ${user.id},
              is_guest = FALSE,
              has_progress = site_visits.has_progress OR ${hasProgress},
              used_sections = CASE
                WHEN ${sec} <> '' AND NOT (COALESCE(site_visits.used_sections, '[]'::jsonb) ? ${sec})
                THEN COALESCE(site_visits.used_sections, '[]'::jsonb) || ${secArr}::jsonb
                ELSE COALESCE(site_visits.used_sections, '[]'::jsonb)
              END,
              last_seen = NOW(),
              last_page = ${page}
          `;
          await sql`UPDATE users SET last_seen_at = NOW() WHERE id = ${user.id}`;
        } else {
          // Only record as guest if no valid session; never downgrade a logged-in visitor_id on transient checks
          const cookies = parseCookies(request);
          if (cookies.athar_session) return json({ ok: true });
          await sql`
            INSERT INTO site_visits (visitor_id, user_id, is_guest, has_progress, used_sections, first_seen, last_seen, last_page)
            VALUES (${visitorId}, NULL, TRUE, ${hasProgress}, ${secArr}::jsonb, NOW(), NOW(), ${page})
            ON CONFLICT (visitor_id) DO UPDATE SET
              last_seen = NOW(),
              last_page = ${page},
              has_progress = site_visits.has_progress OR ${hasProgress},
              used_sections = CASE
                WHEN ${sec} <> '' AND NOT (COALESCE(site_visits.used_sections, '[]'::jsonb) ? ${sec})
                THEN COALESCE(site_visits.used_sections, '[]'::jsonb) || ${secArr}::jsonb
                ELSE COALESCE(site_visits.used_sections, '[]'::jsonb)
              END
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
      return json({ ok: true });
    }

    if (body.action === 'delete_day') {
      const cookies = parseCookies(request);
      const session = verifyToken(cookies[ADMIN_COOKIE]);
      if (!session) return json({ error: 'غير مصرّح' }, 401);
      const day = String(body.day || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json({ error: 'تاريخ غير صالح' }, 400);
      await ensureSchema();
      const sql = getSql();
      await sql`DELETE FROM site_visits WHERE last_seen::date = ${day}::date`;
      return json({ ok: true });
    }

    if (body.action === 'delete_user_tracking') {
      const cookies = parseCookies(request);
      const session = verifyToken(cookies[ADMIN_COOKIE]);
      if (!session) return json({ error: 'غير مصرّح' }, 401);
      const userId = Number(body.userId || 0);
      if (!Number.isInteger(userId) || userId <= 0) return json({ error: 'معرّف غير صالح' }, 400);
      await ensureSchema();
      const sql = getSql();
      await sql`DELETE FROM site_visits WHERE user_id = ${userId}`;
      await sql`UPDATE users SET tracking_hidden = TRUE, last_seen_at = NULL WHERE id = ${userId}`;
      return json({ ok: true });
    }

    if (body.action === 'delete_feedback') {
      const cookies = parseCookies(request);
      const session = verifyToken(cookies[ADMIN_COOKIE]);
      if (!session) return json({ error: 'غير مصرّح' }, 401);
      const id = Number(body.id || 0);
      if (!Number.isInteger(id) || id <= 0) return json({ error: 'معرّف غير صالح' }, 400);
      await ensureSchema();
      const sql = getSql();
      await sql`DELETE FROM feedback_messages WHERE id = ${id}`;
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
      pushCount,
      referredCount,
      recentUsers,
      dailyVisits,
      feedbackList,
      guestSections,
    ] = await Promise.all([
      sql`
        SELECT
          COUNT(DISTINCT user_id) FILTER (WHERE last_seen >= NOW() - INTERVAL '5 minutes' AND is_guest = FALSE AND user_id IS NOT NULL)::int AS online_users,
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
          COUNT(*) FILTER (WHERE is_guest = TRUE AND has_progress = TRUE)::int AS guests_with_progress,
          COUNT(*) FILTER (WHERE is_guest = TRUE AND has_progress = TRUE AND last_seen >= CURRENT_DATE)::int AS guests_with_progress_today,
          COUNT(DISTINCT user_id) FILTER (WHERE is_guest = FALSE AND user_id IS NOT NULL AND last_seen >= CURRENT_DATE)::int AS logged_visits_today
        FROM site_visits
      `,
      sql`SELECT COUNT(*)::int AS c FROM kids`,
      sql`SELECT COUNT(*)::int AS c FROM family_groups`,
      sql`SELECT COUNT(DISTINCT user_id)::int AS c FROM push_subscriptions WHERE enabled = TRUE`,
      sql`SELECT COUNT(*)::int AS c FROM users WHERE referred_by IS NOT NULL`,
      sql`
        SELECT
          u.id,
          u.name,
          u.email,
          u.created_at,
          GREATEST(
            COALESCE(u.last_seen_at, u.created_at),
            COALESCE((SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id), u.created_at),
            COALESCE((SELECT MAX(d.updated_at) FROM daily_deeds d WHERE d.user_id = u.id), u.created_at),
            COALESCE((SELECT MAX(q.updated_at) FROM qada_prayers q WHERE q.user_id = u.id), u.created_at),
            COALESCE((SELECT MAX(qb.updated_at) FROM quran_bookmarks qb WHERE qb.user_id = u.id), u.created_at),
            COALESCE((SELECT MAX(kp.updated_at) FROM kid_daily_progress kp JOIN kids k ON k.id = kp.kid_id WHERE k.user_id = u.id), u.created_at),
            COALESCE((SELECT MAX(v.last_seen) FROM site_visits v WHERE v.user_id = u.id), u.created_at)
          ) AS last_active,
          (SELECT COUNT(*)::int FROM daily_deeds d WHERE d.user_id = u.id) AS active_days,
          (SELECT COUNT(*)::int FROM kids k WHERE k.user_id = u.id) AS kids_count,
          (SELECT COUNT(*)::int FROM users r WHERE r.referred_by = u.id) AS invited_count,
          EXISTS (
            SELECT 1 FROM daily_deeds d
            WHERE d.user_id = u.id AND d.state::text <> '{}'
          ) AS has_user_progress,
          EXISTS (
            SELECT 1 FROM kid_daily_progress kp
            JOIN kids k ON k.id = kp.kid_id
            WHERE k.user_id = u.id AND (kp.stars > 0 OR kp.state::text <> '{}')
          ) AS has_kids_progress,
          ARRAY_REMOVE(ARRAY[
            CASE WHEN EXISTS (SELECT 1 FROM daily_deeds d WHERE d.user_id = u.id AND d.state::text <> '{}') THEN 'deeds' END,
            CASE WHEN EXISTS (SELECT 1 FROM daily_deeds d WHERE d.user_id = u.id AND d.state ? '_wird') THEN 'wird' END,
            CASE WHEN EXISTS (SELECT 1 FROM daily_deeds d WHERE d.user_id = u.id AND d.state ? '_tasbih') THEN 'tasbih' END,
            CASE WHEN EXISTS (SELECT 1 FROM daily_deeds d WHERE d.user_id = u.id AND (d.state ? '_azkar_sabah' OR d.state ? '_azkar_masaa')) THEN 'azkar' END,
            CASE WHEN EXISTS (SELECT 1 FROM daily_deeds d WHERE d.user_id = u.id AND d.state ? '_kread') THEN 'knowledge' END,
            CASE WHEN EXISTS (SELECT 1 FROM daily_deeds d WHERE d.user_id = u.id AND d.state ? '_readAdvices') THEN 'guidance' END,
            CASE WHEN EXISTS (SELECT 1 FROM quran_bookmarks qb WHERE qb.user_id = u.id) THEN 'quran' END,
            CASE WHEN EXISTS (SELECT 1 FROM qada_prayers q WHERE q.user_id = u.id AND q.initial_total > 0) THEN 'qada' END,
            CASE WHEN EXISTS (SELECT 1 FROM kids k WHERE k.user_id = u.id) THEN 'kids' END,
            CASE WHEN EXISTS (SELECT 1 FROM family_members fm WHERE fm.user_id = u.id) THEN 'family' END,
            CASE WHEN EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.user_id = u.id AND ps.enabled = TRUE) THEN 'push' END
          ], NULL) AS used_sections,
          TO_CHAR(ld.deed_date, 'YYYY-MM-DD') AS latest_deed_date,
          ld.state AS latest_deed_state,
          (SELECT qb.page FROM quran_bookmarks qb WHERE qb.user_id = u.id LIMIT 1) AS quran_page,
          (SELECT TO_CHAR(qb.updated_at, 'YYYY-MM-DD') FROM quran_bookmarks qb WHERE qb.user_id = u.id LIMIT 1) AS quran_updated_date,
          (SELECT TO_CHAR(MAX(kp.progress_date), 'YYYY-MM-DD') FROM kid_daily_progress kp JOIN kids k ON k.id = kp.kid_id WHERE k.user_id = u.id AND (kp.stars > 0 OR kp.state::text <> '{}')) AS latest_kid_date,
          (SELECT v.used_sections FROM site_visits v WHERE v.user_id = u.id ORDER BY v.last_seen DESC LIMIT 1) AS latest_visit_sections,
          (SELECT TO_CHAR(v.last_seen, 'YYYY-MM-DD') FROM site_visits v WHERE v.user_id = u.id ORDER BY v.last_seen DESC LIMIT 1) AS latest_visit_date
        FROM users u
        LEFT JOIN LATERAL (
          SELECT d.deed_date, d.state
          FROM daily_deeds d
          WHERE d.user_id = u.id
          ORDER BY d.deed_date DESC
          LIMIT 1
        ) ld ON TRUE
        WHERE COALESCE(u.tracking_hidden, FALSE) = FALSE
        ORDER BY last_active DESC
        LIMIT 50
      `,
      sql`
        WITH vdays AS (
          SELECT
            last_seen::date AS day_date,
            COUNT(DISTINCT user_id) FILTER (WHERE is_guest = FALSE AND user_id IS NOT NULL)::int AS users_count,
            COUNT(*) FILTER (WHERE is_guest = TRUE)::int AS guests_count,
            COUNT(*) FILTER (WHERE is_guest = TRUE AND has_progress = TRUE)::int AS guests_engaged
          FROM site_visits
          WHERE last_seen >= CURRENT_DATE - INTERVAL '14 days'
          GROUP BY last_seen::date
        ),
        ddays AS (
          SELECT deed_date, COUNT(DISTINCT user_id)::int AS users_engaged
          FROM daily_deeds
          WHERE deed_date >= CURRENT_DATE - INTERVAL '14 days' AND state::text <> '{}'
          GROUP BY deed_date
        )
        SELECT
          TO_CHAR(v.day_date, 'YYYY-MM-DD') AS day,
          v.users_count,
          COALESCE(d.users_engaged, 0)::int AS users_engaged,
          v.guests_count,
          v.guests_engaged
        FROM vdays v
        LEFT JOIN ddays d ON d.deed_date = v.day_date
        ORDER BY v.day_date DESC
      `,
      sql`
        SELECT id, type, email, message, created_at
        FROM feedback_messages
        ORDER BY created_at DESC
        LIMIT 30
      `,
      sql`
        SELECT sec, COUNT(*)::int AS c
        FROM site_visits, jsonb_array_elements_text(COALESCE(used_sections, '[]'::jsonb)) AS sec
        WHERE is_guest = TRUE
        GROUP BY sec
        ORDER BY c DESC
      `,
    ]);

    const todayIso = new Date().toISOString().slice(0, 10);
    const enrichedUsers = recentUsers.map((u) => {
      const lastActiveDate = u.last_active ? new Date(u.last_active).toISOString().slice(0, 10) : '';
      const isToday = lastActiveDate === todayIso;
      const targetDay = isToday ? todayIso : (u.latest_deed_date || u.latest_visit_date || lastActiveDate);
      const hasDeedOnDay = u.latest_deed_date && u.latest_deed_date === targetDay && u.latest_deed_state && typeof u.latest_deed_state === 'object';
      const st = hasDeedOnDay ? u.latest_deed_state : {};
      const pct = Number(st._pct || 0);
      const pts = Number(st._pts || 0);

      const daySecs = new Set();
      if (pts > 0 || pct > 0) daySecs.add('deeds');
      if (st._wird && typeof st._wird === 'object') {
        const wVals = Object.values(st._wird).map(Number).filter((n) => n > 0);
        if (wVals.length) daySecs.add('wird');
      }
      if (st._tasbih && typeof st._tasbih === 'object' && Object.values(st._tasbih).some((n) => Number(n) > 0)) daySecs.add('tasbih');
      if ((Array.isArray(st._azkar_sabah) && st._azkar_sabah.length) || (Array.isArray(st._azkar_masaa) && st._azkar_masaa.length) || (st._azkar_sabah && Object.keys(st._azkar_sabah).length) || (st._azkar_masaa && Object.keys(st._azkar_masaa).length)) daySecs.add('azkar');
      if (Array.isArray(st._kread) && st._kread.length) daySecs.add('knowledge');
      if (Array.isArray(st._readAdvices) && st._readAdvices.length) daySecs.add('guidance');
      if (u.quran_updated_date === targetDay) daySecs.add('quran');
      if (u.latest_kid_date === targetDay) daySecs.add('kids');
      if (u.latest_visit_date === targetDay && Array.isArray(u.latest_visit_sections)) {
        for (const s of u.latest_visit_sections) if (s) daySecs.add(String(s));
      }

      const w = (st._wird && typeof st._wird === 'object') ? st._wird : {};
      const wirdSummary = {
        quran: Number(w.w_quran || 0) >= 1,
        salawat: Number(w.w_salawat || 0),
        dhikr1: Number(w.w_dhikr1 || 0),
        dhikr2: Number(w.w_dhikr2 || 0),
      };
      const hasWirdToday = wirdSummary.quran || wirdSummary.salawat > 0 || wirdSummary.dhikr1 > 0 || wirdSummary.dhikr2 > 0;
      const didSomething = pts > 0 || pct > 0 || hasWirdToday || daySecs.size > 0;

      // Strip raw state so private notes/sins are never sent to admin frontend
      const { latest_deed_state, latest_visit_sections, ...cleanUser } = u;
      return {
        ...cleanUser,
        latest_day: {
          date: targetDay,
          isToday,
          pct,
          pts,
          sections: [...daySecs],
          wird: hasWirdToday ? wirdSummary : null,
          quranPage: (u.quran_updated_date === targetDay && u.quran_page) ? Number(u.quran_page) : null,
          didSomething,
        },
      };
    });

    return json({
      admin: session.u,
      stats: {
        onlineTotal: (onlineRows[0]?.online_users || 0) + (onlineRows[0]?.online_guests || 0),
        onlineUsers: onlineRows[0]?.online_users || 0,
        onlineGuests: onlineRows[0]?.online_guests || 0,
        totalUsers: userCounts[0]?.total_users || 0,
        newToday: userCounts[0]?.new_today || 0,
        new7d: userCounts[0]?.new_7d || 0,
        activeToday: Math.max(userCounts[0]?.active_today || 0, guestCounts[0]?.logged_visits_today || 0),
        totalGuests: guestCounts[0]?.total_guests || 0,
        guestsToday: guestCounts[0]?.guests_today || 0,
        guestsWithProgress: guestCounts[0]?.guests_with_progress || 0,
        guestsWithProgressToday: guestCounts[0]?.guests_with_progress_today || 0,
        totalKids: kidsCount[0]?.c || 0,
        totalFamilyGroups: famCount[0]?.c || 0,
        pushSubscribers: pushCount[0]?.c || 0,
        referredUsers: referredCount[0]?.c || 0,
      },
      recentUsers: enrichedUsers,
      dailyVisits,
      feedbackList,
      guestSections,
    });
  } catch (err) {
    return handleDbError(err);
  }
}
