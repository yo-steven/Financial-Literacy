const courseGrid = document.getElementById('course-grid');
const courseDetail = document.getElementById('course-detail');
const courseDetailInner = document.getElementById('course-detail-inner');
const newsFeed = document.getElementById('news-feed');
let newsPage = 1;
let newsLoaded = false;

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => setTab(tab.dataset.tab));
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST' });
  window.location.href = '/login.html';
});

document.getElementById('back-to-courses').addEventListener('click', () => {
  courseGrid.classList.remove('hidden');
  courseDetail.classList.add('hidden');
});

document.getElementById('load-more-news').addEventListener('click', () => {
  newsPage++;
  loadNews(true);
});

document.getElementById('refresh-news-btn').addEventListener('click', async () => {
  const button = document.getElementById('refresh-news-btn');
  button.disabled = true;
  button.textContent = 'Refreshing';
  showRefreshPanel();
  try {
    await refreshNewsWithProgress();
    await loadNews(false);
  } finally {
    button.disabled = false;
    button.textContent = 'Refresh';
  }
});

function setTab(name) {
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === name));
  document.getElementById('courses-view').classList.toggle('hidden', name !== 'courses');
  document.getElementById('news-view').classList.toggle('hidden', name !== 'news');
  if (name === 'news' && !newsLoaded) loadNews(false);
}

async function loadCourses() {
  courseGrid.innerHTML = '<div class="loading">Loading courses...</div>';
  const response = await fetch('/api/courses');
  const courses = await response.json();

  if (!courses.length) {
    courseGrid.innerHTML = '<div class="empty-state">No courses yet.</div>';
    return;
  }

  courseGrid.innerHTML = courses.map((course) => `
    <button class="course-card" type="button" data-id="${course.id}">
      <img src="${escapeAttr(course.thumbnail || '')}" alt="">
      <span class="course-card-body">
        <strong>${escapeHtml(course.title)}</strong>
        <span>${escapeHtml(course.description || 'No description available.')}</span>
        <span class="badge-gray">${course.video_count} videos</span>
      </span>
    </button>
  `).join('');

  courseGrid.querySelectorAll('.course-card').forEach((card) => {
    card.addEventListener('click', () => openCourse(card.dataset.id));
  });
}

async function openCourse(id) {
  courseGrid.classList.add('hidden');
  courseDetail.classList.remove('hidden');
  courseDetailInner.innerHTML = '<div class="loading">Loading course...</div>';

  const response = await fetch(`/api/courses/${id}`);
  const course = await response.json();

  courseDetailInner.innerHTML = `
    <div class="course-heading">
      <h2>${escapeHtml(course.title)}</h2>
      <p class="muted-text">${escapeHtml(course.description || '')}</p>
    </div>
    <div class="video-list">
      ${course.videos.map((video, index) => `
        <button class="video-row" type="button" data-vid="${video.id}">
          <img src="${escapeAttr(video.thumbnail || '')}" alt="">
          <span class="video-row-info">
            <strong>${index + 1}. ${escapeHtml(video.title)}</strong>
            <span>${formatDuration(video.duration_sec)}</span>
          </span>
        </button>
      `).join('')}
    </div>
  `;

  courseDetail.querySelectorAll('.video-row').forEach((row) => {
    row.addEventListener('click', () => {
      window.location.href = `/watch.html?videoId=${row.dataset.vid}`;
    });
  });
}

async function loadNews(append = false) {
  newsLoaded = true;
  if (!append) {
    newsPage = 1;
    newsFeed.innerHTML = '<div class="loading">Loading news...</div>';
  }

  const response = await fetch(`/api/news?page=${newsPage}&limit=20`);
  const data = await response.json();

  if (!append) newsFeed.innerHTML = '';

  if (!data.articles.length && !append) {
    newsFeed.innerHTML = '<div class="empty-state">No news yet. Refresh the feed to check for new articles.</div>';
    document.getElementById('load-more-news').classList.add('hidden');
    return;
  }

  newsFeed.insertAdjacentHTML('beforeend', data.articles.map((article) => `
    <article class="news-card">
      <div class="news-card-meta">
        <span>${escapeHtml(article.source || 'Financial News')}</span>
        <span>${formatDate(article.published_at || article.scraped_at)}</span>
      </div>
      <h2>${escapeHtml(article.title || 'Untitled article')}</h2>
      <p>${escapeHtml(truncate(article.summary || '', 180))}</p>
      <div class="news-card-foot">
        <div class="news-tags">${(article.tags || []).slice(0, 3).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>
        <a href="${escapeAttr(article.url)}" target="_blank" rel="noopener">Open</a>
      </div>
    </article>
  `).join(''));

  document.getElementById('load-more-news').classList.toggle('hidden', data.total <= newsPage * data.limit);
}

async function refreshNewsWithProgress() {
  const response = await fetch('/api/news/refresh-stream', { method: 'POST' });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => ({}));
    updateRefreshPanel({ step: 'error', error: data.error || 'Refresh failed' });
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        updateRefreshPanel(JSON.parse(payload));
      } catch {
        // Ignore partial event chunks.
      }
    }
  }
}

function showRefreshPanel() {
  document.getElementById('news-refresh-panel').classList.remove('hidden');
  document.getElementById('news-refresh-label').textContent = 'Connecting to sources';
  document.getElementById('news-refresh-counts').textContent = '0 saved';
  document.getElementById('news-refresh-bar').style.width = '4%';
  document.getElementById('news-refresh-log').innerHTML = '';
}

function updateRefreshPanel(event) {
  const label = document.getElementById('news-refresh-label');
  const counts = document.getElementById('news-refresh-counts');
  const bar = document.getElementById('news-refresh-bar');
  const log = document.getElementById('news-refresh-log');

  const checked = event.checked || 0;
  const added = event.added || 0;
  const skipped = event.skipped || 0;
  const errors = event.errors || 0;
  const sourceCount = event.sourceCount || 1;
  const sourceIndex = event.sourceIndex || 0;

  counts.textContent = `${added} saved · ${checked} checked · ${skipped} skipped${errors ? ` · ${errors} errors` : ''}`;
  const progress = event.step === 'complete' || event.step === 'done'
    ? 100
    : Math.min(96, Math.max(8, Math.round((sourceIndex / sourceCount) * 100)));
  bar.style.width = `${progress}%`;

  const messages = {
    start: `Checking ${sourceCount} sources`,
    source: `Scanning ${friendlySource(event.source)}`,
    article: `Checking ${friendlySource(event.url)}`,
    saved: `Saved: ${event.title}`,
    skipped: `Skipped: ${event.reason}`,
    complete: `Refresh complete`,
    done: `Refresh complete`,
    error: event.error || 'Refresh failed',
    'source-error': `Source failed: ${friendlySource(event.source)}`,
    'article-error': `Article failed: ${friendlySource(event.url)}`,
  };

  label.textContent = messages[event.step] || 'Refreshing news';
  if (['saved', 'source', 'source-error', 'article-error', 'complete', 'done', 'error'].includes(event.step)) {
    const row = document.createElement('div');
    row.className = `refresh-log-row ${event.step.includes('error') ? 'error' : ''}`;
    row.textContent = label.textContent;
    log.prepend(row);
  }
}

function friendlySource(value) {
  if (!value) return 'source';
  try {
    return new URL(value).hostname.replace(/^www\./, '');
  } catch {
    return String(value);
  }
}

function formatDuration(seconds) {
  if (!seconds) return '';
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${minutes}:${String(secs).padStart(2, '0')}`;
}

function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function truncate(value, maxChars) {
  const text = String(value || '');
  return text.length > maxChars ? `${text.slice(0, maxChars - 3).trim()}...` : text;
}

loadCourses();
