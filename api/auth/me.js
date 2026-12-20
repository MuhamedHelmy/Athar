import { getSessionUser, json, handleDbError } from '../_db.js';

export async function GET(request) {
  try {
    const user = await getSessionUser(request);
    return json({ user });
  } catch (err) {
    if (err && err.code === 'DATABASE_NOT_CONFIGURED') {
      return json({ user: null, dbConfigured: false }, 200);
    }
    return handleDbError(err);
  }
}
