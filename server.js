require('dotenv').config();

const cookieParser = require('cookie-parser');
const cron = require('node-cron');
const express = require('express');
const session = require('express-session');
const fs = require('fs');
const path = require('path');

const initSchema = require('./db/schema');
const BetterSqliteSessionStore = require('./db/sessionStore');
const authRoutes = require('./routes/auth');
const courseRoutes = require('./routes/courses');
const videoRoutes = require('./routes/videos');
const qaRoutes = require('./routes/qa');
const quizRoutes = require('./routes/quiz');
const newsRoutes = require('./routes/news');
const { requireAuth } = require('./middleware/auth');
const { rateLimit } = require('./middleware/rateLimit');
const { scrapeAndStoreNews } = require('./services/newsScraper');

const app = express();
const dataDir = path.resolve(path.dirname(process.env.DB_PATH || './data/finlit.db'));

fs.mkdirSync(dataDir, { recursive: true });
initSchema();

if (!process.env.SESSION_SECRET) {
  console.warn('[config] SESSION_SECRET is not set. Use .env for production.');
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(session({
  store: new BetterSqliteSessionStore(),
  secret: process.env.SESSION_SECRET || 'development-only-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  },
}));

app.use('/api/auth', rateLimit({
  name: 'auth',
  windowMs: Number(process.env.AUTH_RATE_LIMIT_WINDOW_MS || 15 * 60_000),
  max: Number(process.env.AUTH_RATE_LIMIT_MAX || 8),
  message: 'Too many login attempts. Try again later.',
}), authRoutes);
app.use('/login.html', express.static(path.join(__dirname, 'public/login.html')));
app.use('/css', express.static(path.join(__dirname, 'public/css')));
app.use('/js/login.js', express.static(path.join(__dirname, 'public/js/login.js')));

app.get('/', (req, res) => {
  if (req.session.authenticated) return res.redirect('/index.html');
  return res.redirect('/login.html');
});

app.use(requireAuth);
app.use('/api', rateLimit({
  name: 'api',
  windowMs: Number(process.env.API_RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.API_RATE_LIMIT_MAX || 120),
}));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/courses', courseRoutes);
app.use('/api/videos', videoRoutes);
app.use('/api/videos', qaRoutes);
app.use('/api/videos', quizRoutes);
app.use('/api/news', newsRoutes);

cron.schedule('0 7 * * *', () => {
  console.log('[cron] Running daily news scrape');
  scrapeAndStoreNews().catch((err) => console.error('[cron]', err));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
