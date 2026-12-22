import * as webpush from 'web-push';
import { ensureSchema, getSql, getSessionUser, verifyPassword, hashPassword, json, handleDbError } from '../_db.js';

const PUSH_MESSAGES = [
  // تسبيح وأذكار
  { title: 'سبحان الله وبحمده', body: 'سبحان الله العظيم' },
  { title: 'اللهم صلِّ وسلِّم على نبينا محمد ﷺ', body: 'صلِّ على الحبيب الآن واكسب عشر صلوات من الله' },
  { title: 'أستغفر الله العظيم', body: 'الذي لا إله إلا هو الحي القيوم وأتوب إليه' },
  { title: 'لا حول ولا قوة إلا بالله', body: 'كنز من كنوز الجنة — رددها الآن' },
  { title: 'الباقيات الصالحات', body: 'سبحان الله، والحمد لله، ولا إله إلا الله، والله أكبر' },
  { title: 'لا إله إلا الله وحده لا شريك له', body: 'له الملك وله الحمد وهو على كل شيء قدير' },
  { title: 'سبحان الله وبحمده', body: 'عدد خلقه، ورضا نفسه، وزنة عرشه، ومداد كلماته' },
  { title: 'لا إله إلا أنت سبحانك', body: 'إني كنت من الظالمين' },
  // إشراقات (آيات وأحاديث وحِكم)
  { title: '﴿ ألا بذكر الله تطمئن القلوب ﴾', body: 'اذكر الله الآن ولو بتسبيحة خفيفة' },
  { title: '﴿ فاذكروني أذكركم ﴾', body: 'واشكروا لي ولا تكفرون' },
  { title: 'أحب الأعمال إلى الله أدومها وإن قل', body: 'استمر على وردك اليومي ولو بالقليل' },
  { title: '﴿ إن الحسنات يذهبن السيئات ﴾', body: 'جدّد يومك بعمل صالح الآن' },
  { title: 'يا مقلّب القلوب', body: 'ثبّت قلبي على دينك' },
  { title: 'لا تحقرن من المعروف شيئاً', body: 'ولو أن تلقى أخاك بوجه طلق' },
  { title: 'ربنا آتنا في الدنيا حسنة', body: 'وفي الآخرة حسنة وقنا عذاب النار' },
  { title: 'الكلمة الطيبة صدقة', body: 'اغتنمها اليوم مع من حولك' },
  { title: 'وردك اليومي من القرآن', body: 'لا تنسَ قراءة صفحة واحدة على الأقل اليوم' },
  { title: 'رضيت بالله رباً', body: 'وبالإسلام ديناً، وبمحمد ﷺ نبياً ورسولاً' },
];

function getContextPushMessages() {
  const ctx = [];
  const now = new Date();
  // Cairo/Egypt local hour & weekday
  let hour = now.getUTCHours() + 2;
  if (hour >= 24) hour -= 24;
  let wd = now.getDay();
  let hm = 0, hd = 0;
  try {
    const cairoParts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(now);
    const hVal = Number(cairoParts.find(p => p.type === 'hour')?.value);
    if (!isNaN(hVal)) hour = hVal;
    const wMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    const wStr = cairoParts.find(p => p.type === 'weekday')?.value;
    if (wStr in wMap) wd = wMap[wStr];
    const hParts = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'numeric' }).formatToParts(now);
    hm = Number(hParts.find(p => p.type === 'month')?.value || 0);
    hd = Number(hParts.find(p => p.type === 'day')?.value || 0);
  } catch { }

  // 1) Prayer & Time-of-Day reminders (clean, concise 1-line body)
  if (hour >= 2 && hour < 5) {
    ctx.push({ title: 'الثلث الأخير من الليل', body: 'اغتنم ركعتين ودعوة مستجابة قبل الفجر' });
    ctx.push({ title: 'اقترب أذان الفجر', body: 'تجهّز لصلاة الفجر وركعتي سنتها' });
  } else if (hour >= 5 && hour < 11) {
    ctx.push({ title: 'أذكار الصباح', body: 'حصّن يومك بأذكار الصباح وابدأه بالتوكّل على الله' });
    ctx.push({ title: 'وقت صلاة الضحى', body: 'ركعتان خفيفتان من الضحى تُجزئان عن ٣٦٠ صدقة' });
  } else if (hour >= 11 && hour < 14) {
    ctx.push({ title: 'صلاة الظهر في وقتها', body: 'لا تؤخّر صلاة الظهر وحافظ عليها في وقتها' });
  } else if (hour >= 14 && hour < 17) {
    ctx.push({ title: 'صلاة العصر في وقتها', body: 'حافظ على الصلاة الوسطى ولا تنشغل عنها' });
  } else if (hour >= 17 && hour < 20) {
    ctx.push({ title: 'أذكار المساء والمغرب', body: 'لا تنسَ أذكار المساء وصلاة المغرب والعشاء' });
  } else if (hour >= 20 || hour < 2) {
    ctx.push({ title: 'أذكار قبل النوم', body: 'اختم يومك بركعة وتر وسورة الملك وأذكار النوم' });
  }

  // 2) Weekly Sunnah occasions
  if (wd === 5) {
    ctx.push({ title: 'يوم الجمعة المبارك', body: 'سورة الكهف والإكثار من الصلاة على النبي ﷺ' });
  }
  if (wd === 1 || wd === 4) {
    ctx.push({ title: wd === 1 ? 'اليوم الاثنين — تُعرض فيه الأعمال' : 'اليوم الخميس — تُعرض فيه الأعمال', body: 'جدّد نيتك واغتنمه بالصيام أو الذكر والعمل الصالح' });
  }

  // 3) Hijri Months & Rituals
  const SACRED_NAMES = { 1: 'المحرّم', 7: 'رجب', 11: 'ذي القعدة', 12: 'ذي الحجة' };
  if (SACRED_NAMES[hm]) {
    ctx.push({ title: `نحن في شهر ${SACRED_NAMES[hm]} (من الأشهر الحرم)`, body: 'تعظم فيه الحسنات وتُجتنب فيه الذنوب' });
  }
  if (hd === 12) {
    ctx.push({ title: 'غداً تبدأ الأيام البيض', body: 'أيام ١٣ و١٤ و١٥ — انوِ صيامها كصيام الدهر كله' });
  } else if (hd >= 13 && hd <= 15) {
    const hdAr = Number(hd).toLocaleString('ar-EG');
    ctx.push({ title: `اليوم ${hdAr} من الشهر — من الأيام البيض`, body: 'اغتنمه بالصيام أو الصدقة وكثرة الذكر' });
  }
  if (hm === 7 && hd >= 20) {
    ctx.push({ title: 'يقترب شعبان ورمضان', body: 'استعد من الآن بالقرآن والصيام وتقليل الملهيات' });
  }
  if (hm === 8) {
    ctx.push({ title: 'شهر شعبان المبارك', body: 'شهر تُرفع فيه الأعمال إلى رب العالمين' });
  }
  if (hm === 9) {
    if (hd >= 28) {
      ctx.push({ title: 'تذكير بزكاة الفطر', body: 'بادر بإخراج زكاة الفطر قبل صلاة العيد' });
    } else if (hd >= 21) {
      ctx.push({ title: 'العشر الأواخر من رمضان', body: 'اللهم إنك عفو تحب العفو فاعف عني' });
    } else {
      ctx.push({ title: 'رمضان المبارك', body: 'اغتنم ساعاته بالقرآن والذكر والدعاء' });
    }
  }
  if (hm === 10 && hd >= 2 && hd <= 7) {
    ctx.push({ title: 'صيام الست من شوال', body: 'من صام رمضان ثم أتبعه ستاً من شوال كان كصيام الدهر' });
  }
  if (hm === 12 && hd >= 1 && hd <= 9) {
    ctx.push({ title: 'عشر ذي الحجة المباركة', body: 'أكثر من التكبير والتهليل والتحميد والعمل الصالح' });
  }
  return ctx;
}

function getVapidConfig() {
  const pub = (process.env.VAPID_PUBLIC_KEY || '').trim();
  const priv = (process.env.VAPID_PRIVATE_KEY || '').trim();
  const sub = (process.env.VAPID_SUBJECT || 'mailto:athar-app@example.com').trim();
  if (!pub || !priv) return null;
  webpush.setVapidDetails(sub, pub, priv);
  return { pub, priv };
}

function pickPushMessage() {
  const ctx = getContextPushMessages();
  // Mix: 50% contextual (prayer/time/Hijri season/ritual) + 50% general (tasbih/ishraqat)
  if (ctx.length && Math.random() < 0.55) {
    return ctx[Math.floor(Math.random() * ctx.length)];
  }
  return PUSH_MESSAGES[Math.floor(Math.random() * PUSH_MESSAGES.length)];
}

// In-memory 60s cache per date for registered-user Wird completion counts (saves Neon queries)
let wirdStatsCache = { date: '', at: 0, map: {} };
async function getRegisteredWirdStats(sql, date) {
  if (wirdStatsCache.date === date && Date.now() - wirdStatsCache.at < 60_000) {
    return wirdStatsCache.map;
  }
  try {
    const rows = await sql`
      SELECT d.state, u.prefs
      FROM daily_deeds d
      JOIN users u ON u.id = d.user_id
      WHERE d.deed_date = ${date}::date
        AND d.state ? '_wird'
    `;
    const [yy, mm, dd] = date.split('-').map(Number);
    const isFri = new Date(Date.UTC(yy, mm - 1, dd)).getUTCDay() === 5;
    const map = {};
    const bump = (id, tgt) => {
      const k = `${id}:${tgt}`;
      map[k] = (map[k] || 0) + 1;
    };
    for (const row of rows) {
      const w = row.state?._wird;
      if (!w || typeof w !== 'object') continue;
      const savedT = (row.state?._wirdT && typeof row.state._wirdT === 'object') ? row.state._wirdT : {};
      const lvl = Math.max(0, Number(row.prefs?.wirdProfile?.level || 0));
      const baseTarget = Math.min(3000, 200 + lvl * 200);
      const salawatTarget = isFri ? Math.min(10000, 1000 + lvl * 1000) : baseTarget;
      const targets = {
        w_quran: 1,
        w_salawat: Number(savedT.w_salawat || salawatTarget),
        w_dhikr1: Number(savedT.w_dhikr1 || baseTarget),
        w_dhikr2: Number(savedT.w_dhikr2 || baseTarget),
      };
      for (const [id, tgt] of Object.entries(targets)) {
        if (tgt > 0 && Number(w[id] || 0) >= tgt) bump(id, tgt);
      }
    }
    wirdStatsCache = { date, at: Date.now(), map };
    return map;
  } catch {
    return wirdStatsCache.map || {};
  }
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
      const payload = JSON.stringify({ ...msg, url: '/', tag: 'athar-dhikr' });

      for (const s of due) {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            payload,
            { TTL: 1800 }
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

    const dateParam = url.searchParams.get('date');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateParam || '')
      ? dateParam
      : new Date().toISOString().slice(0, 10);

    if (!user) {
      if (url.searchParams.get('init') === '1') {
        try {
          await ensureSchema();
          const sql = getSql();
          const wirdStats = await getRegisteredWirdStats(sql, date);
          return json({ user: null, wirdStats });
        } catch {
          return json({ user: null, wirdStats: {} });
        }
      }
      return json({ user: null });
    }

    if (url.searchParams.get('init') !== '1') {
      const sql = getSql();
      await sql`
        UPDATE users SET last_seen_at = NOW()
        WHERE id = ${user.id} AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '60 seconds')
      `.catch(() => { });
      return json({ user });
    }

    // Bundled startup payload: 1 API call instead of 5 (saves ~80% Vercel & Neon usage!)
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
      getRegisteredWirdStats(sql, date),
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

    const [history, totals, customDeeds, qadaRows, wirdStats] = await Promise.all(queries);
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
      wirdStats,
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
        ).catch(() => { });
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
      const payload = JSON.stringify({ ...msg, url: '/', tag: 'athar-dhikr' });
      let sent = 0;
      for (const s of subs) {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 1800 });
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

    // Save user preferences (adhanEnabled, timeFmt, zakatFitrYear, wird) in Neon
    if (body.prefs && typeof body.prefs === 'object') {
      const cur = (user.prefs && typeof user.prefs === 'object') ? user.prefs : {};
      const next = { ...cur };
      if (typeof body.prefs.adhanEnabled === 'boolean') next.adhanEnabled = body.prefs.adhanEnabled;
      if (typeof body.prefs.vibEnabled === 'boolean') next.vibEnabled = body.prefs.vibEnabled;
      if (typeof body.prefs.tickSoundEnabled === 'boolean') next.tickSoundEnabled = body.prefs.tickSoundEnabled;
      if (body.prefs.timeFmt === '12' || body.prefs.timeFmt === '24') next.timeFmt = body.prefs.timeFmt;
      if (Number.isInteger(body.prefs.zakatFitrYear)) next.zakatFitrYear = body.prefs.zakatFitrYear;
      if (body.prefs.wird && typeof body.prefs.wird === 'object') next.wird = body.prefs.wird;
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
