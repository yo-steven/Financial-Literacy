const router = require('express').Router();
const db = require('../db/db');
const { rateLimit } = require('../middleware/rateLimit');
const { generateQuizQuestions } = require('../services/deepseek');

router.get('/:id/quiz', (req, res) => {
  const questions = db.prepare(`
    SELECT id, question, options, difficulty
    FROM quiz_questions
    WHERE video_id = ?
    ORDER BY RANDOM()
  `).all(req.params.id);

  const parsed = questions.map((question) => ({
    ...question,
    options: safeJson(question.options, []),
  }));

  res.json(parsed);
});

router.post('/:id/quiz/generate', rateLimit({
  name: 'quiz-generate',
  windowMs: Number(process.env.QUIZ_RATE_LIMIT_WINDOW_MS || 60 * 60_000),
  max: Number(process.env.QUIZ_RATE_LIMIT_MAX || 3),
  message: 'Quiz generation is rate-limited. Try again later.',
}), async (req, res) => {
  const video = db.prepare(`
    SELECT v.id, v.title, t.full_text
    FROM videos v
    LEFT JOIN transcripts t ON t.video_id = v.id
    WHERE v.id = ?
  `).get(req.params.id);

  if (!video) return res.status(404).json({ error: 'Video not found' });
  if (!video.full_text) return res.status(400).json({ error: 'Transcript required before quiz generation' });

  const existing = db.prepare(`
    SELECT id, question, options, difficulty
    FROM quiz_questions
    WHERE video_id = ?
    ORDER BY id ASC
  `).all(video.id);

  if (existing.length > 0) {
    return res.json(existing.map((question) => ({
      ...question,
      options: safeJson(question.options, []),
    })));
  }

  try {
    const questions = await generateQuizQuestions(video.full_text, video.title);
    if (!questions.length) {
      return res.status(502).json({ error: 'Could not generate quiz questions' });
    }

    saveQuestions(video.id, questions);
    const saved = db.prepare(`
      SELECT id, question, options, difficulty
      FROM quiz_questions
      WHERE video_id = ?
      ORDER BY id ASC
    `).all(video.id);

    return res.json(saved.map((question) => ({
      ...question,
      options: safeJson(question.options, []),
    })));
  } catch (err) {
    console.error('[quiz generate]', err);
    return res.status(500).json({ error: err.message });
  }
});

const saveQuestions = db.transaction((videoId, questions) => {
  const insert = db.prepare(`
    INSERT INTO quiz_questions (video_id, question, options, difficulty)
    VALUES (?, ?, ?, ?)
  `);

  for (const question of questions) {
    insert.run(videoId, question.question, JSON.stringify(question.options), question.difficulty || 'medium');
  }

  db.prepare('UPDATE videos SET has_quiz = 1 WHERE id = ?').run(videoId);
});

function safeJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

module.exports = router;
