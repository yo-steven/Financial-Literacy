const cheerio = require('cheerio');
const db = require('../db/db');
const { fetchRenderedHtml } = require('./steelScraper');

const USER_AGENT = 'FinLitPlatform/1.0 (+https://example.com)';
const DEFAULT_FEEDS = [
  'https://www.cnbc.com/id/10001147/device/rss/rss.html',
  'https://www.cnbc.com/id/100003114/device/rss/rss.html',
  'https://finance.yahoo.com/news/rssindex',
];

async function scrapeAndStoreNews(onProgress = () => {}) {
  const sources = getSources();
  let added = 0;
  let checked = 0;
  let skipped = 0;
  let errors = 0;

  onProgress({ step: 'start', sourceCount: sources.length, added, checked, skipped, errors });

  for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex++) {
    const source = sources[sourceIndex];
    onProgress({ step: 'source', source, sourceIndex: sourceIndex + 1, sourceCount: sources.length, added, checked, skipped, errors });

    const links = await discoverArticleLinks(source).catch((err) => {
      console.warn(`[news] source failed ${source}:`, err.message);
      errors++;
      onProgress({ step: 'source-error', source, error: err.message, added, checked, skipped, errors });
      return [];
    });

    const limit = Number(process.env.NEWS_ARTICLE_LIMIT_PER_SOURCE || 14);
    for (const url of links.slice(0, limit)) {
      checked++;
      onProgress({ step: 'article', source, url, checked, added, skipped, errors });

      if (!isAllowedArticleUrl(url)) {
        skipped++;
        onProgress({ step: 'skipped', reason: 'filtered-url', url, checked, added, skipped, errors });
        continue;
      }
      if (db.prepare('SELECT id FROM news_articles WHERE url = ?').get(url)) {
        skipped++;
        onProgress({ step: 'skipped', reason: 'duplicate-url', url, checked, added, skipped, errors });
        continue;
      }

      try {
        const article = await fetchArticle(url);
        if (!isUsefulArticle(article)) {
          skipped++;
          onProgress({ step: 'skipped', reason: 'not-finance-news', title: article.title, url, checked, added, skipped, errors });
          continue;
        }
        if (isDuplicateTitle(article.title)) {
          skipped++;
          onProgress({ step: 'skipped', reason: 'duplicate-title', title: article.title, url, checked, added, skipped, errors });
          continue;
        }

        const summary = summarizeArticle(article);
        db.prepare(`
          INSERT INTO news_articles (title, url, source, content, summary, tags, published_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          article.title,
          article.url,
          article.source,
          article.content,
          summary.summary,
          JSON.stringify(summary.tags),
          article.publishedAt,
        );
        added++;
        onProgress({ step: 'saved', title: article.title, source: article.source, url, checked, added, skipped, errors });
        await delay(Number(process.env.NEWS_REQUEST_DELAY_MS || 750));
      } catch (err) {
        console.warn(`[news] article failed ${url}:`, err.message);
        errors++;
        onProgress({ step: 'article-error', url, error: err.message, checked, added, skipped, errors });
      }
    }
  }

  onProgress({ step: 'complete', checked, added, skipped, errors });
  return added;
}

function getSources() {
  const feeds = splitEnv(process.env.NEWS_FEEDS);
  const sources = splitEnv(process.env.NEWS_SOURCES);
  if (feeds.length && process.env.NEWS_USE_PAGE_SOURCES !== 'true') return feeds;
  return [...feeds, ...sources, ...(feeds.length || sources.length ? [] : DEFAULT_FEEDS)];
}

function splitEnv(value) {
  return String(value || '')
    .split(',')
    .map((source) => source.trim())
    .filter(Boolean);
}

async function discoverArticleLinks(sourceUrl) {
  if (isFeedUrl(sourceUrl)) {
    const feedLinks = await discoverFeedLinks(sourceUrl);
    if (feedLinks.length) return feedLinks;
  }

  const html = await fetchHtml(sourceUrl, { preferSteel: Boolean(process.env.STEEL_API_KEY) });
  const $ = cheerio.load(html);
  const base = new URL(sourceUrl);
  const links = new Set();

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;

    try {
      const url = new URL(href, base).toString().split('#')[0];
      if (!isLikelyArticle(url, base.hostname) || !isAllowedArticleUrl(url)) return;
      links.add(url);
    } catch {
      // Ignore malformed links.
    }
  });

  return [...links];
}

async function discoverFeedLinks(feedUrl) {
  const xml = await fetchText(feedUrl, 'application/rss+xml,application/xml,text/xml');
  const $ = cheerio.load(xml, { xmlMode: true });
  const links = [];

  $('item, entry').each((_, item) => {
    const $item = $(item);
    const rawLink =
      clean($item.find('link').first().text()) ||
      clean($item.find('link[href]').first().attr('href')) ||
      clean($item.find('guid').first().text());

    if (!rawLink) return;
    try {
      const url = new URL(rawLink, feedUrl).toString().split('#')[0];
      if (isAllowedArticleUrl(url)) links.push(url);
    } catch {
      // Ignore malformed feed links.
    }
  });

  return [...new Set(links)];
}

async function fetchArticle(url) {
  const html = await fetchHtml(url);
  const $ = cheerio.load(html);
  const parsed = new URL(url);

  $('script, style, nav, footer, header, aside, form, noscript, svg').remove();

  const title = clean(
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="twitter:title"]').attr('content') ||
    $('h1').first().text() ||
    $('title').text(),
  );

  const publishedAt =
    $('meta[property="article:published_time"]').attr('content') ||
    $('meta[name="date"]').attr('content') ||
    $('meta[name="pubdate"]').attr('content') ||
    $('time[datetime]').first().attr('datetime') ||
    null;

  const description = clean(
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="twitter:description"]').attr('content'),
  );

  const articleText = cleanArticleText(
    $('article [data-test-locator="articleBody"]').text() ||
    $('article .caas-body').text() ||
    $('[data-testid="article-body"]').text() ||
    $('article').text() ||
    $('main').text() ||
    $('body').text(),
  );

  return {
    title: cleanTitle(title),
    url,
    source: parsed.hostname.replace(/^www\./, ''),
    description,
    content: articleText,
    publishedAt,
  };
}

async function fetchHtml(url, options = {}) {
  if (options.preferSteel && process.env.STEEL_API_KEY) {
    try {
      return await fetchRenderedHtml(url);
    } catch (err) {
      console.warn(`[news] Steel render failed for ${url}, using HTTP fallback:`, err.message);
    }
  }

  try {
    const html = await fetchText(url, 'text/html,application/xhtml+xml');
    if (html.length > 1500 || !process.env.STEEL_API_KEY) return html;
  } catch (err) {
    if (!process.env.STEEL_API_KEY) throw err;
    console.warn(`[news] HTTP fetch failed for ${url}, using Steel:`, err.message);
  }

  return fetchRenderedHtml(url);
}

async function fetchText(url, accept) {
  const response = await fetch(url, {
    headers: {
      'user-agent': USER_AGENT,
      accept,
    },
  });

  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

function isLikelyArticle(url, sourceHost) {
  const parsed = new URL(url);
  if (parsed.hostname.replace(/^www\./, '') !== sourceHost.replace(/^www\./, '')) return false;
  if (parsed.pathname.length < 12) return false;
  return /\/(news|article|markets|finance|personal-finance|investing|money|business)\//i.test(parsed.pathname) ||
    /\d{4}\/\d{2}\/\d{2}/.test(parsed.pathname);
}

function isAllowedArticleUrl(url) {
  const parsed = new URL(url);
  const host = parsed.hostname.replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();
  const full = `${host}${path}`;

  if (/\.(jpg|jpeg|png|gif|webp|svg|pdf|mp4|zip)$/i.test(path)) return false;
  if (/(quote|screener|calendar|portfolio|watchlists|markets\/stocks|markets\/crypto|markets\/currencies|markets\/world-indices|research|lookup|most-active|top-gainers|top-losers|trending-tickers|52-week|heatmap|comparison|newsletters|personal-finance$)/i.test(full)) {
    return false;
  }

  if (host === 'finance.yahoo.com') {
    return /^\/news\/.+/.test(path) && path !== '/news/' && path !== '/news';
  }

  if (host.endsWith('reuters.com')) {
    return /^\/(business|markets|world|legal|technology)\//.test(path) && path.split('/').length >= 4;
  }

  if (host.endsWith('investopedia.com')) {
    return !/^\/(news|personal-finance|investing)\/?$/.test(path) &&
      /^\/(news|personal-finance|investing)\//.test(path);
  }

  if (host.endsWith('cnbc.com')) {
    return /^\/\d{4}\/\d{2}\/\d{2}\//.test(path);
  }

  if (host.endsWith('bbc.com') || host.endsWith('bbci.co.uk')) {
    return /^\/news\//.test(path);
  }

  return /\/(news|article|markets|finance|personal-finance|investing|money|business)\//i.test(path) ||
    /\/\d{4}\/\d{2}\/\d{2}\//.test(path);
}

function isUsefulArticle(article) {
  if (!article.title || !article.content || article.content.length < 350) return false;
  if (/(homepage|home page|sign up|newsletter|most active stocks|top stock gains|top daily losses|highest dividend stocks|most expensive stocks|large cap stocks|small cap stocks|trending stocks|60 minutes|mayoral|fifa|trademark lawsuit|\badmin\b|sanctuary cities)/i.test(article.title)) {
    return false;
  }
  return isFinanceRelevant(`${article.title} ${article.description || ''} ${article.content.slice(0, 700)}`);
}

function isDuplicateTitle(title) {
  const normalized = normalizeTitle(title);
  const rows = db.prepare('SELECT title FROM news_articles ORDER BY scraped_at DESC LIMIT 300').all();
  return rows.some((row) => normalizeTitle(row.title) === normalized);
}

function summarizeArticle(article) {
  const description = clean(article.description);
  return {
    summary: description.length > 80 ? truncate(description, 260) : firstSentences(article.content, 2, 260),
    tags: inferTags(`${article.title} ${article.description || ''}`).slice(0, 4),
  };
}

function firstSentences(text, count, maxChars) {
  const cleanText = clean(text);
  const sentences = cleanText.match(/[^.!?]+[.!?]+/g) || [cleanText];
  const summary = sentences.slice(0, count).join(' ').trim();
  return truncate(summary || cleanText, maxChars);
}

function inferTags(text) {
  const lower = String(text || '').toLowerCase();
  const tags = [];
  const checks = [
    ['Markets', ['stock', 'market', 'nasdaq', 'dow', 's&p', 'shares', 'equities']],
    ['Economy', ['inflation', 'fed', 'rates', 'jobs', 'gdp', 'economy', 'tariff']],
    ['Investing', ['invest', 'portfolio', 'fund', 'etf', 'bond']],
    ['Personal Finance', ['credit card', 'mortgage', 'savings', 'loan', 'retirement', '401']],
    ['Crypto', ['bitcoin', 'crypto', 'ethereum', 'defi']],
    ['Earnings', ['earnings', 'revenue', 'profit', 'guidance']],
  ];

  for (const [tag, words] of checks) {
    if (words.some((word) => lower.includes(word))) tags.push(tag);
  }

  return tags.length ? tags : ['Finance'];
}

function isFinanceRelevant(text) {
  return /(stock|market|nasdaq|dow|s&p|shares|equities|economy|economic|inflation|fed|interest rate|rates|jobs|gdp|tariff|invest|portfolio|fund|etf|bond|credit|mortgage|savings|loan|retirement|401|bitcoin|crypto|ethereum|earnings|revenue|profit|guidance|valuation|bank|oil|energy prices|finance|debt|dividend|treasury)/i.test(text);
}

function cleanArticleText(text) {
  return clean(text)
    .replace(/^Skip NavigationMarketsBusinessInvestingTechPoliticsVideoWatchlistInvesting ClubPROLivestreamMenu/i, '')
    .replace(/\bShareSaveAdd as preferred on Google\b/gi, ' ')
    .replace(/\bKey Points\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitle(title) {
  return clean(title).replace(/\s+-\s+Yahoo Finance$/i, '');
}

function normalizeTitle(title) {
  return clean(title).toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function truncate(text, maxChars) {
  if (!text || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 3).trim()}...`;
}

function isFeedUrl(url) {
  return /(rss|feed|xml)/i.test(url);
}

function clean(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function delay(ms) {
  if (!ms || ms < 1) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  scrapeAndStoreNews,
};
