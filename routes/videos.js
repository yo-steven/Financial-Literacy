const router = require('express').Router();
const db = require('../db/db');

router.get('/:id', (req, res) => {
  const video = db.prepare('SELECT * FROM videos WHERE id = ?').get(req.params.id);
  if (!video) return res.status(404).json({ error: 'Not found' });

  video.transcript = db.prepare('SELECT full_text FROM transcripts WHERE video_id = ?').get(req.params.id) || null;
  return res.json(video);
});

module.exports = router;
