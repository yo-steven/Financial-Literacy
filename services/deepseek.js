const DEFAULT_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-v4-pro';
const DEFAULT_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';

async function streamQA({ question, context, videoTitle, emitToken }) {
  if (!process.env.DEEPSEEK_API_KEY) {
    emitToken('AI answers are not configured yet. Add DEEPSEEK_API_KEY to enable Q&A.');
    return;
  }

  const prompt = [
    `Video title: ${videoTitle}`,
    'Use only the transcript context below. If the context does not contain the answer, say so and suggest what to review.',
    '',
    'Transcript context:',
    context || '(No transcript context was found.)',
    '',
    `Question: ${question}`,
  ].join('\n');

  const response = await deepseekRequest({
    model: DEFAULT_MODEL,
    max_tokens: 900,
    stream: true,
    messages: [
      {
        role: 'system',
        content: 'You are a clear, practical financial literacy tutor. Be concise, accurate, and beginner-friendly. Format answers for chat: use short paragraphs, bullets for steps or examples, and bold only for key terms. Do not over-format.',
      },
      { role: 'user', content: prompt },
    ],
  });

  if (!response.ok || !response.body) {
    throw new Error(await errorMessage(response));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === '[DONE]') continue;

      try {
        const data = JSON.parse(payload);
        const token = data.choices?.[0]?.delta?.content;
        if (token) emitToken(token);
      } catch {
        // Ignore malformed stream fragments.
      }
    }
  }
}

async function generateQuizQuestions(transcriptText, videoTitle) {
  if (!process.env.DEEPSEEK_API_KEY || !transcriptText) return [];

  const prompt = `
Create 5 multiple-choice quiz questions for this financial literacy lesson.
Return only valid JSON in this shape:
{
  "questions": [
    {
      "question": "Question text",
      "difficulty": "easy|medium|hard",
      "options": [
        {"text": "Choice", "correct": false, "explanation": "Why this is right or wrong"},
        {"text": "Choice", "correct": true, "explanation": "Why this is right"}
      ]
    }
    ]
}

Video title: ${videoTitle}
Transcript:
${transcriptText.slice(0, 12000)}
`;

  let parsed;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const text = await completeText(prompt, 'You write strict, valid JSON for educational quizzes. Do not include markdown.', {
      response_format: { type: 'json_object' },
    });

    try {
      parsed = parseJsonPayload(text);
      break;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }

  const questions = Array.isArray(parsed) ? parsed : parsed.questions;

  return (Array.isArray(questions) ? questions : [])
    .filter((item) => item.question && Array.isArray(item.options) && item.options.some((option) => option.correct))
    .slice(0, 8);
}

async function summarizeArticle({ title, content }) {
  const fallback = summarizeWithoutAi(content);
  if (!process.env.DEEPSEEK_API_KEY || !content) {
    return { summary: fallback, tags: inferTags(`${title} ${content}`) };
  }

  const prompt = `
Summarize this financial news article for a beginner in 2 short sentences.
Then provide 3 to 5 simple tags.
Return only JSON: {"summary":"...","tags":["..."]}.

Title: ${title}
Article:
${content.slice(0, 10000)}
`;

  try {
    const text = await completeText(prompt, 'You summarize financial news for everyday learners.', {
      response_format: { type: 'json_object' },
    });
    const parsed = parseJsonPayload(text);
    return {
      summary: parsed.summary || fallback,
      tags: Array.isArray(parsed.tags) ? parsed.tags.slice(0, 5) : inferTags(`${title} ${content}`),
    };
  } catch (err) {
    console.warn('[deepseek] summary fallback:', err.message);
    return { summary: fallback, tags: inferTags(`${title} ${content}`) };
  }
}

async function completeText(prompt, system, extraBody = {}) {
  const response = await deepseekRequest({
    model: DEFAULT_MODEL,
    max_tokens: 1600,
    stream: false,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
    ...extraBody,
  });

  if (!response.ok) throw new Error(await errorMessage(response));
  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

function deepseekRequest(body) {
  return fetch(`${DEFAULT_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify(body),
  });
}

async function errorMessage(response) {
  try {
    const data = await response.json();
    return data.error?.message || `DeepSeek request failed with ${response.status}`;
  } catch {
    return `DeepSeek request failed with ${response.status}`;
  }
}

function parseJsonPayload(text) {
  const json = extractJson(text);
  return JSON.parse(json);
}

function extractJson(text) {
  const trimmed = String(text || '').trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim();
  const firstArray = trimmed.indexOf('[');
  const firstObject = trimmed.indexOf('{');
  const first = [firstArray, firstObject].filter((index) => index >= 0).sort((a, b) => a - b)[0];
  if (first === undefined) return trimmed;

  const open = trimmed[first];
  const close = open === '[' ? ']' : '}';
  const last = trimmed.lastIndexOf(close);
  return trimmed.slice(first, last + 1);
}

function summarizeWithoutAi(content) {
  const clean = String(content || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const words = clean.split(' ').slice(0, 55).join(' ');
  return words + (clean.split(' ').length > 55 ? '...' : '');
}

function inferTags(text) {
  const lower = String(text || '').toLowerCase();
  const tags = [];
  const checks = [
    ['Investing', ['stock', 'market', 'invest', 'portfolio', 'fund']],
    ['Budgeting', ['budget', 'saving', 'spending']],
    ['Credit', ['credit', 'debt', 'loan', 'mortgage']],
    ['Retirement', ['retirement', '401', 'pension', 'ira']],
    ['Economy', ['inflation', 'rates', 'fed', 'economy', 'jobs']],
    ['Taxes', ['tax', 'irs']],
  ];

  for (const [tag, terms] of checks) {
    if (terms.some((term) => lower.includes(term))) tags.push(tag);
  }

  return tags.length ? tags.slice(0, 5) : ['Finance'];
}

module.exports = {
  streamQA,
  generateQuizQuestions,
  summarizeArticle,
};
