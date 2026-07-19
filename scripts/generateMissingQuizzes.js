require('dotenv').config();

const initSchema = require('../db/schema');
const db = require('../db/db');
const { generateQuizQuestions } = require('../services/deepseek');

async function main() {
  initSchema();

  const rows = db.prepare(`
    SELECT v.id, v.title, t.full_text
    FROM videos v
    JOIN transcripts t ON t.video_id = v.id
    WHERE v.has_transcript = 1
      AND NOT EXISTS (SELECT 1 FROM quiz_questions q WHERE q.video_id = v.id)
    ORDER BY v.order_index ASC
  `).all();

  console.log(`[quiz] ${rows.length} videos need quizzes`);

  for (const [index, video] of rows.entries()) {
    console.log(`[quiz] ${index + 1}/${rows.length} ${video.title}`);
    const questions = await generateQuizQuestions(video.full_text, video.title);
    if (!questions.length) {
      console.log(`[quiz] skipped ${video.title}`);
      continue;
    }

    saveQuestions(video.id, questions);
    console.log(`[quiz] saved ${questions.length}`);
    await delay(Number(process.env.QUIZ_GENERATE_DELAY_MS || 1200));
  }

  db.pragma('wal_checkpoint(TRUNCATE)');
}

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

function delay(ms) {
  if (!ms || ms < 1) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
