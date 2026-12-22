import { neon } from '@neondatabase/serverless';
import crypto from 'node:crypto';

let _sql = null;
let _schemaPromise = null;

export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    const err = new Error('DATABASE_NOT_CONFIGURED');
    err.code = 'DATABASE_NOT_CONFIGURED';
    throw err;
  }
  if (!_sql) {
    _sql = neon(url);
  }
  return _sql;
}

export async function ensureSchema() {
  if (!_schemaPromise) {
    _schemaPromise = (async () => {
      const sql = getSql();
      await sql`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS sessions (
          token TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TIMESTAMPTZ NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS daily_deeds (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          deed_date DATE NOT NULL,
          state JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, deed_date)
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS kids (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          age INTEGER NOT NULL CHECK (age >= 2 AND age <= 18),
          emoji TEXT NOT NULL DEFAULT '🦁',
          color TEXT NOT NULL DEFAULT '#ffb547',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS kid_daily_progress (
          kid_id INTEGER NOT NULL REFERENCES kids(id) ON DELETE CASCADE,
          deed_date DATE NOT NULL,
          state JSONB NOT NULL DEFAULT '{}'::jsonb,
          stars INTEGER NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (kid_id, deed_date)
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS custom_deeds (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'akhlaq',
          pts INTEGER NOT NULL DEFAULT 15,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS quran_bookmarks (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          page INTEGER NOT NULL DEFAULT 1 CHECK (page >= 1 AND page <= 604),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS qada_prayers (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          fajr INTEGER NOT NULL DEFAULT 0,
          dhuhr INTEGER NOT NULL DEFAULT 0,
          asr INTEGER NOT NULL DEFAULT 0,
          maghrib INTEGER NOT NULL DEFAULT 0,
          isha INTEGER NOT NULL DEFAULT 0,
          initial_total INTEGER NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS family_groups (
          code TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS family_members (
          group_code TEXT NOT NULL REFERENCES family_groups(code) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (group_code, user_id)
        )
      `;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ DEFAULT NOW()`;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS prefs JSONB NOT NULL DEFAULT '{}'::jsonb`;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT`;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS referred_by INTEGER REFERENCES users(id) ON DELETE SET NULL`;
      await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS tracking_hidden BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ref_code ON users(referral_code) WHERE referral_code IS NOT NULL`;
      await sql`CREATE INDEX IF NOT EXISTS idx_users_ref_by ON users(referred_by) WHERE referred_by IS NOT NULL`;
      await sql`ALTER TABLE qada_prayers ADD COLUMN IF NOT EXISTS pin_code TEXT NOT NULL DEFAULT ''`;
      await sql`ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS has_progress BOOLEAN NOT NULL DEFAULT FALSE`;
      await sql`ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS used_sections JSONB NOT NULL DEFAULT '[]'::jsonb`;
      await sql`
        CREATE TABLE IF NOT EXISTS site_visits (
          visitor_id TEXT PRIMARY KEY,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          is_guest BOOLEAN NOT NULL DEFAULT TRUE,
          first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_page TEXT NOT NULL DEFAULT '/'
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS feedback_messages (
          id SERIAL PRIMARY KEY,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          type TEXT NOT NULL DEFAULT 'suggestion',
          email TEXT NOT NULL,
          message TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS password_resets (
          email TEXT PRIMARY KEY,
          code_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          interval_hours INTEGER NOT NULL DEFAULT 3,
          enabled BOOLEAN NOT NULL DEFAULT TRUE,
          last_sent_at TIMESTAMPTZ,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `;
      await sql`CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_push_due ON push_subscriptions(last_sent_at) WHERE enabled = TRUE`;
      await sql`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_kids_user ON kids(user_id)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_visits_seen ON site_visits(last_seen DESC)`;
    })().catch((err) => {
      _schemaPromise = null;
      throw err;
    });
  }
  return _schemaPromise;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  const [salt, keyHex] = String(stored || '').split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function parseCookies(request) {
  const header = request.headers.get('cookie') || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function isSecureRequest(request) {
  const proto = request.headers.get('x-forwarded-proto') || '';
  if (proto) return proto === 'https';
  return request.url.startsWith('https://');
}

export function makeSessionCookie(token, request) {
  const maxAge = 60 * 60 * 24 * 30;
  const secure = isSecureRequest(request) ? '; Secure' : '';
  return `athar_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function clearSessionCookie(request) {
  const secure = isSecureRequest(request) ? '; Secure' : '';
  return `athar_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export async function createSession(userId) {
  const sql = getSql();
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
  await sql`
    INSERT INTO sessions (token, user_id, expires_at)
    VALUES (${token}, ${userId}, ${expiresAt})
  `;
  return token;
}

export async function getSessionUser(request) {
  const cookies = parseCookies(request);
  const token = cookies.athar_session;
  if (!token) return null;
  await ensureSchema();
  const sql = getSql();
  const rows = await sql`
    SELECT u.id, u.name, u.email, u.created_at, COALESCE(u.prefs, '{}'::jsonb) AS prefs
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ${token} AND s.expires_at > NOW()
    LIMIT 1
  `;
  return rows[0] || null;
}

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export function handleDbError(err) {
  console.error('[athar-api]', err);
  if (err && err.code === 'DATABASE_NOT_CONFIGURED') {
    return json(
      { error: 'قاعدة بيانات Neon لسه مش مربوطة بالمشروع. اربط Neon من Vercel Storage الأول.' },
      503
    );
  }
  return json({ error: 'حصل خطأ في الخادم، حاول تاني بعد لحظات.' }, 500);
}
