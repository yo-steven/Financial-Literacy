const router = require('express').Router();
const db = require('../db/db');
const { rateLimit } = require('../middleware/rateLimit');
const { scrapeAndStoreNews } = require('../services/newsScraper');

let refreshRunning = false;

router.get('/', (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const total = db.prepare('SELECT COUNT(*) AS n FROM news_articles').get().n;
  const articles = db.prepare(`
    SELECT id, title, url, source, summary, tags, published_at, scraped_at
    FROM news_articles
    ORDER BY COALESCE(published_at, scraped_at) DESC
    LIMIT ? OFFSET ?
  `).all(limit, offset);

  res.json({
    articles: articles.map((article) => ({
      ...article,
      tags: safeJson(article.tags, []),
    })),
    total,
    page,
    limit,
  });
});

router.post('/refresh', rateLimit({
  name: 'news-refresh',
  windowMs: Number(process.env.NEWS_REFRESH_RATE_LIMIT_WINDOW_MS || 15 * 60_000),
  max: Number(process.env.NEWS_REFRESH_RATE_LIMIT_MAX || 4),
  message: 'News refresh is rate-limited. Try again later.',
}), async (req, res) => {
  if (refreshRunning) {
    return res.status(409).json({ error: 'A news refresh is already running.' });
  }

  refreshRunning = true;
  try {
    const added = await scrapeAndStoreNews();
    res.json({ ok: true, added });
  } catch (err) {
    console.error('[news refresh]', err);
    res.status(500).json({ error: err.message });
  } finally {
    refreshRunning = false;
  }
});

router.post('/refresh-stream', rateLimit({
  name: 'news-refresh-stream',
  windowMs: Number(process.env.NEWS_REFRESH_RATE_LIMIT_WINDOW_MS || 15 * 60_000),
  max: Number(process.env.NEWS_REFRESH_RATE_LIMIT_MAX || 4),
  message: 'News refresh is rate-limited. Try again later.',
}), async (req, res) => {
  if (refreshRunning) {
    return res.status(409).json({ error: 'A news refresh is already running.' });
  }

  refreshRunning = true;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const emit = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  try {
    const added = await scrapeAndStoreNews(emit);
    emit({ step: 'done', added });
  } catch (err) {
    console.error('[news refresh stream]', err);
    emit({ step: 'error', error: err.message });
  } finally {
    refreshRunning = false;
    res.write('data: [DONE]\n\n');
    res.end();
  }
});

function safeJson(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

module.exports = router;
