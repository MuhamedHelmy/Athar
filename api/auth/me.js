import webpush from 'web-push';
import { ensureSchema, getSql, getSessionUser, verifyPassword, hashPassword, json, handleDbError } from '../_db.js';

const PUSH_MESSAGES = [
  { title: '📿 تسبيحة خفيفة', body: 'سبحان الله وبحمده، سبحان الله العظيم — كلمتان خفيفتان على اللسان ثقيلتان في الميزان (متفق عليه)' },
  { title: '💚 الصلاة على النبي ﷺ', body: 'اللهم صلِّ وسلِّم على نبينا محمد — «من صلّى عليّ واحدة صلّى الله عليه عشراً» (رواه مسلم)' },
  { title: '🤲 استغفر الله', body: 'أستغفر الله العظيم الذي لا إله إلا هو الحي القيوم وأتوب إليه 🌿' },
  { title: '✨ كنز من كنوز الجنة', body: 'لا حول ولا قوة إلا بالله — «ألا أدلّك على كنزٍ من كنوز الجنة؟» (متفق عليه)' },
  { title: '📖 آية وتأمل', body: '﴿ أَلَا بِذِكْرِ اللَّهِ تَطْمَئِنُّ الْقُلُوبُ ﴾ — سورة الرعد · ٢٨' },
  { title: '🌿 الباقيات الصالحات', body: 'سبحان الله، والحمد لله، ولا إله إلا الله، والله أكبر 🌙' },
  { title: '📖 آية اليوم', body: '﴿ فَاذْكُرُونِي أَذْكُرْكُمْ وَاشْكُرُوا لِي وَلَا تَكْفُرُونِ ﴾ — سورة البقرة · ١٥٢' },
  { title: '🕊️ حديث شريف', body: '«أحبُّ الأعمالِ إلى اللهِ أدومُها وإن قلَّ» — متفق عليه' },
  { title: '✨ ذكرٌ عظيم', body: 'لا إله إلا الله وحده لا شريك له، له الملك وله الحمد وهو على كل شيء قدير' },
  { title: '📖 آية وتذكير', body: '﴿ إِنَّ الْحَسَنَاتِ يُذْهِبْنَ السَّيِّئَاتِ ۚ ذَٰلِكَ ذِكْرَىٰ لِلذَّاكِرِينَ ﴾ — سورة هود · ١١٤' },
  { title: '🤲 دعاء قصير', body: 'يا مقلّب القلوب ثبّت قلبي على دينك — رواه الترمذي' },
  { title: '🌟 تبسّمك صدقة', body: '«لا تحقرنَّ من المعروف شيئاً، ولو أن تلقى أخاك بوجهٍ طلق» — رواه مسلم' },
  { title: '📿 تذكير بالذكر', body: 'سبحان الله وبحمده عدد خلقه، ورضا نفسه، وزنة عرشه، ومداد كلماته — رواه مسلم' },
  { title: '🤲 دعاء جامع', body: '﴿ رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ ﴾' },
  { title: '🕊️ الكلمة الطيبة', body: '«الكلمةُ الطيبةُ صدقةٌ» — متفق عليه' },
  { title: '📖 وِردك اليومي', body: 'لا تنسَ وردك اليومي من القرآن ولو صفحة واحدة — ﴿ وَرَتِّلِ الْقُرْآنَ تَرْتِيلًا ﴾' },
  { title: '🤲 دعاء الهمّ والفرج', body: 'لا إله إلا أنت سبحانك إني كنت من الظالمين 🌿' },
  { title: '✨ رضا وقناعة', body: 'رضيت بالله رباً، وبالإسلام ديناً، وبمحمد ﷺ نبياً ورسولاً' },
];

function getVapidConfig() {
  const pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const sub = (process.env.VAPID_SUBJECT || 'mailto:athar-app@example.com').trim();
  if (!pub || !priv) return null;
  webpush.setVapidDetails(sub, pub, priv);
  return { pub, priv };
}

function pickPushMessage() {
  return PUSH_MESSAGES[Math.floor(Math.random() * PUSH_MESSAGES.length)];
}

export async function GET(request) {
  try {
    const url = new URL(request.url);

    // 1) Scheduled Cron Push Dispatcher (called by Vercel Cron or free cron-job.org every hour)
    if (url.searchParams.get('cronPush') === '1') {
      const secret = (process.env.PUSH_CRON_SECRET || '').trim();
      const qSecret = (url.searchParams.get('secret') || '').trim();
      const authHdr = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
      if (!secret || (qSecret !== secret && authHdr !== secret)) {
        return json({ error: 'Unauthorized' }, 401);
      }
      if (!getVapidConfig()) {
        return json({ error: 'VAPID keys not configured' }, 503);
      }
      await ensureSchema();
      const sql = getSql();
      const due = await sql`
        SELECT id, endpoint, p256dh, auth, interval_hours
        FROM push_subscriptions
        WHERE enabled = TRUE
          AND (last_sent_at IS NULL OR last_sent_at <= NOW() - (interval_hours || ' hours')::interval)
        LIMIT 200
      `;
      let sent = 0, removed = 0;
      const msg = pickPushMessage();
      const payload = JSON.stringify({ ...msg, url: '/', tag: 'athar-dhikr-' + Date.now() });

      for (const s of due) {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            payload
          );
          await sql`UPDATE push_subscriptions SET last_sent_at = NOW() WHERE id = ${s.id}`;
          sent++;
        } catch (err) {
          const code = err?.statusCode;
          if (code === 404 || code === 410) {
            await sql`DELETE FROM push_subscriptions WHERE id = ${s.id}`;
            removed++;
          }
        }
      }
      return json({ ok: true, checked: due.length, sent, removed });
    }

    const user = await getSessionUser(request);

    // 2) Fetch VAPID public key + user's push subscription settings
    if (url.searchParams.get('pushKey') === '1') {
      const pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
      if (!user) return json({ publicKey: pub, enabled: false, intervalHours: 3 });
      await ensureSchema();
      const sql = getSql();
      const rows = await sql`
        SELECT enabled, interval_hours
        FROM push_subscriptions
        WHERE user_id = ${user.id} AND enabled = TRUE
        ORDER BY id DESC
        LIMIT 1
      `;
      return json({
        publicKey: pub,
        enabled: !!rows[0]?.enabled,
        intervalHours: Number(rows[0]?.interval_hours || 3),
      });
    }

    if (!user) return json({ user: null });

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

    // Push Notifications: subscribe / save device endpoint + send welcome notification
    if (body.action === 'push_subscribe') {
      const sub = body.subscription || {};
      const endpoint = String(sub.endpoint || '').trim();
      const p256dh = String(sub.keys?.p256dh || '').trim();
      const auth = String(sub.keys?.auth || '').trim();
      const allowed = [1, 2, 3, 4, 6, 12];
      const intervalHours = allowed.includes(Number(body.intervalHours)) ? Number(body.intervalHours) : 3;
      if (!endpoint || !p256dh || !auth) {
        return json({ error: 'بيانات اشتراك الإشعارات غير مكتملة' }, 400);
      }
      await sql`
        INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, interval_hours, enabled, last_sent_at)
        VALUES (${user.id}, ${endpoint}, ${p256dh}, ${auth}, ${intervalHours}, TRUE, NOW())
        ON CONFLICT (endpoint) DO UPDATE SET
          user_id = EXCLUDED.user_id,
          p256dh = EXCLUDED.p256dh,
          auth = EXCLUDED.auth,
          interval_hours = EXCLUDED.interval_hours,
          enabled = TRUE,
          last_sent_at = NOW()
      `;
      if (getVapidConfig()) {
        await webpush.sendNotification(
          { endpoint, keys: { p256dh, auth } },
          JSON.stringify({
            title: '🔔 تم تفعيل إشعارات الأذكار بنجاح',
            body: `سيصلك ذكر أو حديث قصير كل ${intervalHours === 1 ? 'ساعة' : intervalHours === 2 ? 'ساعتين' : intervalHours + ' ساعات'} — سبحان الله وبحمده 🌿`,
            url: '/',
            tag: 'athar-welcome',
          })
        ).catch(() => {});
      }
      return json({ ok: true, enabled: true, intervalHours });
    }

    // Push Notifications: update interval or disable
    if (body.action === 'push_update') {
      const allowed = [1, 2, 3, 4, 6, 12];
      if (body.enabled === false) {
        await sql`DELETE FROM push_subscriptions WHERE user_id = ${user.id}`;
        return json({ ok: true, enabled: false });
      }
      const intervalHours = allowed.includes(Number(body.intervalHours)) ? Number(body.intervalHours) : 3;
      await sql`UPDATE push_subscriptions SET interval_hours = ${intervalHours} WHERE user_id = ${user.id}`;
      return json({ ok: true, intervalHours });
    }

    // Push Notifications: send instant test dhikr to user's subscribed devices
    if (body.action === 'push_test') {
      if (!getVapidConfig()) {
        return json({ error: 'مفاتيح الإشعارات (VAPID) غير مضافة بعد في إعدادات Vercel' }, 503);
      }
      const subs = await sql`
        SELECT id, endpoint, p256dh, auth
        FROM push_subscriptions
        WHERE user_id = ${user.id} AND enabled = TRUE
      `;
      if (!subs.length) return json({ error: 'فعّل الإشعارات أولاً لتجربتها' }, 400);
      const msg = pickPushMessage();
      const payload = JSON.stringify({ ...msg, url: '/', tag: 'athar-test-' + Date.now() });
      let sent = 0;
      for (const s of subs) {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
          sent++;
        } catch (err) {
          if (err?.statusCode === 404 || err?.statusCode === 410) {
            await sql`DELETE FROM push_subscriptions WHERE id = ${s.id}`;
          }
        }
      }
      return json({ ok: sent > 0, sent });
    }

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

    // Save user preferences (adhanEnabled, timeFmt, zakatFitrYear) in Neon
    if (body.prefs && typeof body.prefs === 'object') {
      const cur = (user.prefs && typeof user.prefs === 'object') ? user.prefs : {};
      const next = { ...cur };
      if (typeof body.prefs.adhanEnabled === 'boolean') next.adhanEnabled = body.prefs.adhanEnabled;
      if (body.prefs.timeFmt === '12' || body.prefs.timeFmt === '24') next.timeFmt = body.prefs.timeFmt;
      if (Number.isInteger(body.prefs.zakatFitrYear)) next.zakatFitrYear = body.prefs.zakatFitrYear;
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
