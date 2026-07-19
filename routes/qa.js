const router = require('express').Router();
const db = require('../db/db');
const { rateLimit } = require('../middleware/rateLimit');
const { streamQA } = require('../services/deepseek');
const { searchChunks } = require('../services/ragSearch');

router.post('/:id/qa', rateLimit({
  name: 'qa',
  windowMs: Number(process.env.QA_RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.QA_RATE_LIMIT_MAX || 10),
  message: 'Q&A is rate-limited. Try again later.',
}), async (req, res) => {
  const { question } = req.body || {};
  const videoId = req.params.id;

  if (!question || !question.trim()) {
    return res.status(400).json({ error: 'question required' });
  }
  if (question.length > Number(process.env.QA_MAX_QUESTION_CHARS || 500)) {
    return res.status(400).json({ error: 'question is too long' });
  }

  const video = db.prepare('SELECT title FROM videos WHERE id = ?').get(videoId);
  if (!video) return res.status(404).json({ error: 'Video not found' });

  const chunks = searchChunks(videoId, question, 6);
  const context = chunks.map((chunk) => chunk.chunk_text).join('\n\n---\n\n');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  let answer = '';
  const emitToken = (token) => {
    answer += token;
    res.write(`data: ${JSON.stringify({ token })}\n\n`);
  };

  try {
    await streamQA({ question: question.trim(), context, videoTitle: video.title, emitToken });
    db.prepare('INSERT INTO qa_log (video_id, question, answer) VALUES (?, ?, ?)').run(videoId, question.trim(), answer);
  } catch (err) {
    console.error('[qa]', err);
    res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    res.write('data: [ERROR]\n\n');
  } finally {
    res.write('data: [DONE]\n\n');
    res.end();
  }
});

module.exports = router;
