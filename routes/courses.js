const router = require('express').Router();
const db = require('../db/db');

router.get('/', (req, res) => {
  const courses = db.prepare(`
    SELECT c.*, COUNT(v.id) AS video_count
    FROM courses c
    LEFT JOIN videos v ON v.course_id = c.id
    GROUP BY c.id
    ORDER BY c.created_at DESC
  `).all();

  res.json(courses);
});

router.get('/:id', (req, res) => {
  const course = db.prepare('SELECT * FROM courses WHERE id = ?').get(req.params.id);
  if (!course) return res.status(404).json({ error: 'Not found' });

  course.videos = db.prepare(`
    SELECT id, youtube_id, title, thumbnail, duration_sec, order_index, has_transcript, has_quiz
    FROM videos
    WHERE course_id = ?
    ORDER BY order_index ASC
  `).all(req.params.id);

  return res.json(course);
});

module.exports = router;
