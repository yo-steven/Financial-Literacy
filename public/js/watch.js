const params = new URLSearchParams(location.search);
const videoId = params.get('videoId');
if (!videoId) window.location.href = '/index.html';

let player;
let quizQuestions = [];
let quizIndex = 0;
let quizScore = 0;
let transcriptChunks = [];
let syncInterval;

const qaMessages = document.getElementById('qa-messages');
const qaInput = document.getElementById('qa-input');
const qaSend = document.getElementById('qa-send');
const quizButton = document.getElementById('show-quiz-btn');

async function loadVideo() {
  const response = await fetch(`/api/videos/${videoId}`);
  if (!response.ok) {
    window.location.href = '/index.html';
    return;
  }

  const video = await response.json();
  document.title = `FinLearn - ${video.title}`;
  document.getElementById('video-title-nav').textContent = video.title;
  document.getElementById('video-heading').textContent = video.title;

  if (video.transcript) {
    renderTranscript(video.transcript.full_text);
  } else {
    document.getElementById('transcript-panel').classList.add('hidden');
    document.getElementById('no-transcript').classList.remove('hidden');
  }

  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player('yt-player', {
      videoId: video.youtube_id,
      playerVars: { rel: 0, modestbranding: 1 },
      events: { onStateChange: onPlayerStateChange },
    });
  };

  if (window.YT && window.YT.Player) window.onYouTubeIframeAPIReady();
}

function renderTranscript(fullText) {
  const words = String(fullText || '').split(/\s+/).filter(Boolean);
  const displayChunk = 120;
  transcriptChunks = [];

  for (let i = 0; i < words.length; i += displayChunk) {
    transcriptChunks.push(words.slice(i, i + displayChunk).join(' '));
  }

  document.getElementById('transcript-panel').innerHTML = transcriptChunks.map((chunk, index) => `
    <button class="transcript-chunk" type="button" data-index="${index}">${escapeHtml(chunk)}</button>
  `).join('');
  document.getElementById('transcript-status').textContent = `${transcriptChunks.length} sections`;
}

function onPlayerStateChange(event) {
  if (event.data === 0 && quizQuestions.length > 0) showQuizIntro();
  if (event.data === 1) startTranscriptSync();
}

function startTranscriptSync() {
  clearInterval(syncInterval);
  syncInterval = setInterval(() => {
    if (!player || !player.getCurrentTime || !transcriptChunks.length) return;
    const duration = player.getDuration();
    if (!duration) return;

    const index = Math.min(transcriptChunks.length - 1, Math.floor((player.getCurrentTime() / duration) * transcriptChunks.length));
    document.querySelectorAll('.transcript-chunk').forEach((el, i) => {
      el.classList.toggle('active', i === index);
    });

    const active = document.querySelector('.transcript-chunk.active');
    if (active) active.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, 1000);
}

document.getElementById('transcript-panel').addEventListener('click', (event) => {
  const chunk = event.target.closest('.transcript-chunk');
  if (!chunk || !player || !player.getDuration) return;

  const duration = player.getDuration();
  const seekTo = (Number(chunk.dataset.index) / Math.max(1, transcriptChunks.length)) * duration;
  player.seekTo(seekTo, true);
});

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = `qa-message ${role}`;
  div.innerHTML = `
    <span class="qa-avatar">${role === 'user' ? 'You' : 'F'}</span>
    <span class="qa-bubble"></span>
  `;
  setBubbleContent(div.querySelector('.qa-bubble'), text, role);
  qaMessages.appendChild(div);
  qaMessages.scrollTop = qaMessages.scrollHeight;
  return div.querySelector('.qa-bubble');
}

function setBubbleContent(element, text, role) {
  if (role === 'ai') {
    element.innerHTML = formatAssistantText(text);
  } else {
    element.textContent = text;
  }
}

async function sendQuestion() {
  const question = qaInput.value.trim();
  if (!question) return;

  qaInput.value = '';
  qaSend.disabled = true;
  addMessage('user', question);
  const aiDiv = addMessage('ai', '');

  try {
    const response = await fetch(`/api/videos/${videoId}/qa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
    });

    if (!response.ok || !response.body) {
      aiDiv.textContent = 'Q&A is unavailable for this video.';
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let answer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();
        if (payload === '[DONE]' || payload === '[ERROR]') continue;

        try {
          const data = JSON.parse(payload);
          if (data.token) {
            answer += data.token;
            setBubbleContent(aiDiv, answer, 'ai');
            qaMessages.scrollTop = qaMessages.scrollHeight;
          } else if (data.error) {
            setBubbleContent(aiDiv, data.error, 'ai');
          }
        } catch {
          // Ignore partial SSE chunks.
        }
      }
    }
  } finally {
    qaSend.disabled = false;
    qaInput.focus();
  }
}

qaSend.addEventListener('click', sendQuestion);
qaInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') sendQuestion();
});

async function loadQuiz() {
  const response = await fetch(`/api/videos/${videoId}/quiz`);
  quizQuestions = await response.json();
  quizButton.classList.remove('hidden');
  quizButton.textContent = quizQuestions.length ? 'Quiz' : 'Generate quiz';
}

quizButton.addEventListener('click', async () => {
  if (quizQuestions.length) {
    showQuizIntro();
    return;
  }

  await generateQuiz();
});

async function generateQuiz() {
  quizButton.disabled = true;
  quizButton.textContent = 'Generating...';

  try {
    const response = await fetch(`/api/videos/${videoId}/quiz/generate`, { method: 'POST' });
    const data = await response.json().catch(() => []);

    if (!response.ok) {
      addMessage('ai', data.error || 'I could not generate a quiz for this lesson yet.');
      return;
    }

    quizQuestions = data;
    quizButton.textContent = 'Quiz';
    showQuizIntro();
  } finally {
    quizButton.disabled = false;
    if (!quizQuestions.length) quizButton.textContent = 'Generate quiz';
  }
}

function showQuizIntro() {
  if (!quizQuestions.length) return;
  resetQuizViews();
  document.getElementById('quiz-intro-text').textContent = `${quizQuestions.length} questions on this lesson.`;
  document.getElementById('quiz-modal').classList.remove('hidden');
}

document.getElementById('quiz-start-btn').addEventListener('click', () => {
  document.getElementById('quiz-intro').classList.add('hidden');
  document.getElementById('quiz-body').classList.remove('hidden');
  quizIndex = 0;
  quizScore = 0;
  showQuestion();
});

document.getElementById('quiz-skip-btn').addEventListener('click', closeQuiz);
document.getElementById('quiz-close-btn').addEventListener('click', closeQuiz);
document.getElementById('quiz-x-btn').addEventListener('click', closeQuiz);
document.getElementById('quiz-modal').addEventListener('click', (event) => {
  if (event.target.id === 'quiz-modal') closeQuiz();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeQuiz();
});

function showQuestion() {
  const question = quizQuestions[quizIndex];
  const pct = (quizIndex / quizQuestions.length) * 100;

  document.getElementById('quiz-q-num').textContent = `${quizIndex + 1} / ${quizQuestions.length}`;
  document.getElementById('quiz-progress-fill').style.width = `${pct}%`;
  document.getElementById('quiz-question-text').textContent = question.question;
  document.getElementById('quiz-explanation').classList.add('hidden');
  document.getElementById('quiz-next-btn').classList.add('hidden');

  const options = document.getElementById('quiz-options');
  options.innerHTML = question.options.map((option, index) => `
    <button class="quiz-option" type="button" data-index="${index}">${escapeHtml(option.text)}</button>
  `).join('');

  options.querySelectorAll('.quiz-option').forEach((button) => {
    button.addEventListener('click', () => answerQuestion(button, question));
  });
}

function answerQuestion(button, question) {
  const selectedIndex = Number(button.dataset.index);
  const selected = question.options[selectedIndex];
  const correct = question.options.find((option) => option.correct);

  document.querySelectorAll('.quiz-option').forEach((optionButton, index) => {
    optionButton.disabled = true;
    if (question.options[index].correct) optionButton.classList.add('correct');
    if (index === selectedIndex && !selected.correct) optionButton.classList.add('wrong');
  });

  if (selected.correct) quizScore++;

  if (correct?.explanation) {
    const explanation = document.getElementById('quiz-explanation');
    explanation.textContent = correct.explanation;
    explanation.classList.remove('hidden');
  }

  document.getElementById('quiz-next-btn').classList.remove('hidden');
}

document.getElementById('quiz-next-btn').addEventListener('click', () => {
  quizIndex++;
  if (quizIndex >= quizQuestions.length) showResults();
  else showQuestion();
});

function showResults() {
  document.getElementById('quiz-body').classList.add('hidden');
  document.getElementById('quiz-results').classList.remove('hidden');
  const pct = Math.round((quizScore / quizQuestions.length) * 100);
  document.getElementById('results-score-text').textContent = `${quizScore} / ${quizQuestions.length}`;
  document.getElementById('results-message').textContent = pct >= 80
    ? 'Excellent work. You have a strong grasp of this lesson.'
    : pct >= 50
      ? 'Good effort. Review the missed concepts and try again.'
      : 'Revisit the lesson and focus on the core definitions before trying again.';
}

function resetQuizViews() {
  document.getElementById('quiz-intro').classList.remove('hidden');
  document.getElementById('quiz-body').classList.add('hidden');
  document.getElementById('quiz-results').classList.add('hidden');
}

function closeQuiz() {
  document.getElementById('quiz-modal').classList.add('hidden');
  resetQuizViews();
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

function formatAssistantText(value) {
  const escaped = escapeHtml(value || '').trim();
  if (!escaped) return '';

  const lines = escaped.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const blocks = [];
  let list = [];

  const flushList = () => {
    if (!list.length) return;
    blocks.push(`<ul>${list.map((item) => `<li>${formatInline(item)}</li>`).join('')}</ul>`);
    list = [];
  };

  for (const line of lines) {
    const bullet = line.match(/^[-*]\s+(.+)$/);
    const numbered = line.match(/^\d+[.)]\s+(.+)$/);
    if (bullet || numbered) {
      list.push((bullet || numbered)[1]);
      continue;
    }

    flushList();
    blocks.push(`<p>${formatInline(line)}</p>`);
  }

  flushList();
  return blocks.join('');
}

function formatInline(value) {
  return value
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

loadVideo();
loadQuiz();
addMessage('ai', 'Hi, I can help explain this lesson. Ask me about a concept, a term, or a decision from the video.');
