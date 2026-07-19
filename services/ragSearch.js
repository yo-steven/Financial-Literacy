const db = require('../db/db');

function searchChunks(videoId, question, limit = 5) {
  const terms = buildFtsQuery(question);

  if (terms) {
    try {
      return db.prepare(`
        SELECT tc.chunk_text, tc.start_sec, tc.end_sec, tc.chunk_index, bm25(chunks_fts) AS rank
        FROM chunks_fts
        JOIN transcript_chunks tc ON tc.id = chunks_fts.rowid
        WHERE chunks_fts MATCH ? AND tc.video_id = ?
        ORDER BY rank
        LIMIT ?
      `).all(terms, videoId, limit);
    } catch (err) {
      console.warn('[ragSearch] FTS query failed, using fallback:', err.message);
    }
  }

  return db.prepare(`
    SELECT chunk_text, start_sec, end_sec, chunk_index
    FROM transcript_chunks
    WHERE video_id = ?
    ORDER BY chunk_index ASC
    LIMIT ?
  `).all(videoId, limit);
}

function buildFtsQuery(input) {
  const words = String(input || '')
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g);

  if (!words || words.length === 0) return '';

  return [...new Set(words)]
    .slice(0, 8)
    .map((word) => `"${word.replace(/"/g, '""')}"`)
    .join(' OR ');
}

module.exports = { searchChunks };
