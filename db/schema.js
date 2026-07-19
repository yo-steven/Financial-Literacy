const db = require('./db');

const schema = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS courses (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT NOT NULL,
    description  TEXT,
    thumbnail    TEXT,
    playlist_id  TEXT UNIQUE NOT NULL,
    playlist_url TEXT NOT NULL,
    video_count  INTEGER DEFAULT 0,
    created_at   DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS videos (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id      INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    youtube_id     TEXT UNIQUE NOT NULL,
    title          TEXT NOT NULL,
    description    TEXT,
    thumbnail      TEXT,
    duration_sec   INTEGER,
    order_index    INTEGER NOT NULL,
    has_transcript INTEGER DEFAULT 0,
    has_quiz       INTEGER DEFAULT 0,
    created_at     DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS transcripts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id   INTEGER UNIQUE NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    full_text  TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS transcript_chunks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id    INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    chunk_text  TEXT NOT NULL,
    start_sec   REAL,
    end_sec     REAL,
    chunk_index INTEGER NOT NULL
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    chunk_text,
    video_id UNINDEXED,
    chunk_index UNINDEXED,
    start_sec UNINDEXED,
    content='transcript_chunks',
    content_rowid='id'
  );

  CREATE TABLE IF NOT EXISTS quiz_questions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id   INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    question   TEXT NOT NULL,
    options    TEXT NOT NULL,
    difficulty TEXT DEFAULT 'medium',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS news_articles (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT,
    url          TEXT UNIQUE NOT NULL,
    source       TEXT,
    content      TEXT,
    summary      TEXT,
    tags         TEXT,
    published_at DATETIME,
    scraped_at   DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS qa_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id   INTEGER,
    question   TEXT,
    answer     TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`;

const ftsTriggers = `
  CREATE TRIGGER IF NOT EXISTS transcript_chunks_ai AFTER INSERT ON transcript_chunks BEGIN
    INSERT INTO chunks_fts(rowid, chunk_text, video_id, chunk_index, start_sec)
    VALUES (new.id, new.chunk_text, new.video_id, new.chunk_index, new.start_sec);
  END;

  CREATE TRIGGER IF NOT EXISTS transcript_chunks_ad AFTER DELETE ON transcript_chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, chunk_text, video_id, chunk_index, start_sec)
    VALUES ('delete', old.id, old.chunk_text, old.video_id, old.chunk_index, old.start_sec);
  END;

  CREATE TRIGGER IF NOT EXISTS transcript_chunks_au AFTER UPDATE ON transcript_chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, chunk_text, video_id, chunk_index, start_sec)
    VALUES ('delete', old.id, old.chunk_text, old.video_id, old.chunk_index, old.start_sec);
    INSERT INTO chunks_fts(rowid, chunk_text, video_id, chunk_index, start_sec)
    VALUES (new.id, new.chunk_text, new.video_id, new.chunk_index, new.start_sec);
  END;
`;

module.exports = function initSchema() {
  db.exec(schema);
  db.exec(ftsTriggers);
  console.log('[db] Schema ready');
};
