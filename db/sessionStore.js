const session = require('express-session');
const db = require('./db');

class BetterSqliteSessionStore extends session.Store {
  constructor(options = {}) {
    super();
    this.ttlMs = options.ttlMs || 7 * 24 * 60 * 60 * 1000;
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid TEXT PRIMARY KEY,
        sess TEXT NOT NULL,
        expired_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expired_at ON sessions(expired_at);
    `);
  }

  get(sid, callback) {
    try {
      this.cleanup();
      const row = db.prepare('SELECT sess, expired_at FROM sessions WHERE sid = ?').get(sid);
      if (!row || row.expired_at <= Date.now()) return callback(null, null);
      return callback(null, JSON.parse(row.sess));
    } catch (err) {
      return callback(err);
    }
  }

  set(sid, sess, callback = () => {}) {
    try {
      const expiredAt = this.expiryFromSession(sess);
      db.prepare(`
        INSERT INTO sessions (sid, sess, expired_at)
        VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expired_at = excluded.expired_at
      `).run(sid, JSON.stringify(sess), expiredAt);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  destroy(sid, callback = () => {}) {
    try {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  touch(sid, sess, callback = () => {}) {
    try {
      db.prepare('UPDATE sessions SET expired_at = ? WHERE sid = ?').run(this.expiryFromSession(sess), sid);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  cleanup() {
    db.prepare('DELETE FROM sessions WHERE expired_at <= ?').run(Date.now());
  }

  expiryFromSession(sess) {
    if (sess.cookie?.expires) return new Date(sess.cookie.expires).getTime();
    return Date.now() + this.ttlMs;
  }
}

module.exports = BetterSqliteSessionStore;
