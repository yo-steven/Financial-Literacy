const { YoutubeTranscript } = require('youtube-transcript');
const db = require('../db/db');

function extractPlaylistId(url) {
  const parsed = new URL(url);
  const playlistId = parsed.searchParams.get('list');
  if (!playlistId) throw new Error('Could not extract playlist ID from URL');
  return playlistId;
}

async function ingestPlaylist(playlistUrl, emit = () => {}) {
  const playlistId = extractPlaylistId(playlistUrl);

  emit({ step: 'Fetching playlist details', progress: 2, total: 100 });
  const playlist = await fetchPlaylistDetails(playlistId);

  emit({ step: 'Fetching playlist videos', progress: 5, total: 100 });
  const videos = await fetchPlaylistVideos(playlistId);
  if (videos.length === 0) throw new Error('No videos found in playlist');

  emit({ step: `Found ${videos.length} videos`, progress: 10, total: 100 });
  const durations = await fetchDurations(videos.map((video) => video.videoId));
  const selectedVideos = limitVideos(videos);

  const courseId = upsertCourse({
    playlist,
    playlistId,
    playlistUrl,
    videoCount: selectedVideos.length,
  });

  for (let i = 0; i < selectedVideos.length; i++) {
    const video = selectedVideos[i];
    const baseProgress = 10 + Math.round((i / selectedVideos.length) * 85);
    emit({
      step: `Processing ${i + 1}/${selectedVideos.length}: ${video.title}`,
      progress: baseProgress,
      total: 100,
    });

    let transcript = null;
    try {
      transcript = await fetchTranscript(video.videoId);
    } catch (err) {
      emit({
        step: `Transcript unavailable for ${video.title}`,
        progress: baseProgress,
        total: 100,
        warning: err.message,
      });
    }

    const fullText = transcript ? transcript.map((part) => part.text).join(' ').replace(/\s+/g, ' ').trim() : '';
    const chunks = transcript ? chunkTranscript(transcript) : [];

    const quiz = [];

    saveVideo({
      courseId,
      video,
      durationSec: durations.get(video.videoId) || null,
      fullText,
      chunks,
      quiz,
    });

    await delay(Number(process.env.INGEST_VIDEO_DELAY_MS || 1500));
  }

  emit({ step: 'Course ready', progress: 98, total: 100 });
  return { courseId, videoCount: selectedVideos.length };
}

async function fetchPlaylistDetails(playlistId) {
  const data = await youtubeApi('playlists', {
    part: 'snippet',
    id: playlistId,
    maxResults: '1',
  });

  const playlist = data.items?.[0]?.snippet;
  if (!playlist) throw new Error('Playlist not found');

  return {
    title: playlist.title,
    description: playlist.description,
    thumbnail: playlist.thumbnails?.high?.url || playlist.thumbnails?.default?.url || '',
  };
}

async function fetchPlaylistVideos(playlistId) {
  const videos = [];
  let pageToken;

  do {
    const data = await youtubeApi('playlistItems', {
      part: 'snippet',
      playlistId,
      maxResults: '50',
      pageToken,
    });

    for (const item of data.items || []) {
      const snippet = item.snippet;
      if (snippet?.resourceId?.kind !== 'youtube#video') continue;
      if (snippet.title === 'Deleted video' || snippet.title === 'Private video') continue;

      videos.push({
        videoId: snippet.resourceId.videoId,
        title: snippet.title,
        description: snippet.description,
        thumbnail: snippet.thumbnails?.high?.url || snippet.thumbnails?.default?.url || '',
        position: snippet.position ?? videos.length,
      });
    }

    pageToken = data.nextPageToken;
  } while (pageToken);

  return videos;
}

async function fetchDurations(videoIds) {
  const durations = new Map();

  for (let i = 0; i < videoIds.length; i += 50) {
    const batch = videoIds.slice(i, i + 50);
    const data = await youtubeApi('videos', {
      part: 'contentDetails',
      id: batch.join(','),
    });

    for (const item of data.items || []) {
      durations.set(item.id, parseIsoDuration(item.contentDetails.duration));
    }
  }

  return durations;
}

async function youtubeApi(path, params) {
  if (!process.env.YOUTUBE_API_KEY) {
    throw new Error('YOUTUBE_API_KEY is not configured');
  }

  const url = new URL(`https://www.googleapis.com/youtube/v3/${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, value);
    }
  }
  url.searchParams.set('key', process.env.YOUTUBE_API_KEY);

  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error?.message || `YouTube API request failed with ${response.status}`);
  }

  return data;
}

async function fetchTranscript(videoId) {
  const raw = await YoutubeTranscript.fetchTranscript(videoId);
  return raw.map((part) => ({
    text: String(part.text || '').replace(/\s+/g, ' ').trim(),
    start: Number(part.offset || part.start || 0) / (Number(part.offset || 0) > 10000 ? 1000 : 1),
    duration: Number(part.duration || 0) / (Number(part.duration || 0) > 10000 ? 1000 : 1),
  })).filter((part) => part.text);
}

function chunkTranscript(parts, targetWords = 180) {
  const chunks = [];
  let words = [];
  let startSec = null;
  let endSec = null;

  for (const part of parts) {
    if (startSec === null) startSec = part.start;
    endSec = part.start + part.duration;
    words.push(...part.text.split(/\s+/));

    if (words.length >= targetWords) {
      chunks.push({
        chunk_text: words.join(' '),
        start_sec: startSec,
        end_sec: endSec,
        chunk_index: chunks.length,
      });
      words = [];
      startSec = null;
      endSec = null;
    }
  }

  if (words.length) {
    chunks.push({
      chunk_text: words.join(' '),
      start_sec: startSec,
      end_sec: endSec,
      chunk_index: chunks.length,
    });
  }

  return chunks;
}

function upsertCourse({ playlist, playlistId, playlistUrl, videoCount }) {
  const existing = db.prepare('SELECT id FROM courses WHERE playlist_id = ?').get(playlistId);

  if (existing) {
    db.prepare(`
      UPDATE courses
      SET title = ?, description = ?, thumbnail = ?, playlist_url = ?, video_count = ?
      WHERE id = ?
    `).run(playlist.title, playlist.description, playlist.thumbnail, playlistUrl, videoCount, existing.id);
    return existing.id;
  }

  const result = db.prepare(`
    INSERT INTO courses (title, description, thumbnail, playlist_id, playlist_url, video_count)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(playlist.title, playlist.description, playlist.thumbnail, playlistId, playlistUrl, videoCount);

  return result.lastInsertRowid;
}

const saveVideoTransaction = db.transaction(({ courseId, video, durationSec, fullText, chunks, quiz }) => {
  const existing = db.prepare('SELECT id FROM videos WHERE youtube_id = ?').get(video.videoId);
  let videoDbId;

  if (existing) {
    videoDbId = existing.id;
    db.prepare(`
      UPDATE videos
      SET course_id = ?, title = ?, description = ?, thumbnail = ?, duration_sec = ?, order_index = ?,
          has_transcript = ?, has_quiz = ?
      WHERE id = ?
    `).run(
      courseId,
      video.title,
      video.description,
      video.thumbnail,
      durationSec,
      video.position,
      fullText ? 1 : 0,
      quiz.length ? 1 : 0,
      videoDbId,
    );

    db.prepare('DELETE FROM transcripts WHERE video_id = ?').run(videoDbId);
    db.prepare('DELETE FROM transcript_chunks WHERE video_id = ?').run(videoDbId);
    db.prepare('DELETE FROM quiz_questions WHERE video_id = ?').run(videoDbId);
  } else {
    const result = db.prepare(`
      INSERT INTO videos
        (course_id, youtube_id, title, description, thumbnail, duration_sec, order_index, has_transcript, has_quiz)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      courseId,
      video.videoId,
      video.title,
      video.description,
      video.thumbnail,
      durationSec,
      video.position,
      fullText ? 1 : 0,
      quiz.length ? 1 : 0,
    );
    videoDbId = result.lastInsertRowid;
  }

  if (fullText) {
    db.prepare('INSERT INTO transcripts (video_id, full_text) VALUES (?, ?)').run(videoDbId, fullText);
  }

  const chunkInsert = db.prepare(`
    INSERT INTO transcript_chunks (video_id, chunk_text, start_sec, end_sec, chunk_index)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const chunk of chunks) {
    chunkInsert.run(videoDbId, chunk.chunk_text, chunk.start_sec, chunk.end_sec, chunk.chunk_index);
  }

  const quizInsert = db.prepare(`
    INSERT INTO quiz_questions (video_id, question, options, difficulty)
    VALUES (?, ?, ?, ?)
  `);
  for (const question of quiz) {
    quizInsert.run(videoDbId, question.question, JSON.stringify(question.options), question.difficulty || 'medium');
  }
});

function saveVideo(payload) {
  saveVideoTransaction(payload);
}

function parseIsoDuration(iso) {
  const match = String(iso || '').match(/^P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return null;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

function limitVideos(videos) {
  const max = Number(process.env.INGEST_MAX_VIDEOS || 0);
  return max > 0 ? videos.slice(0, max) : videos;
}

function delay(ms) {
  if (!ms || ms < 1) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  ingestPlaylist,
  extractPlaylistId,
  parseIsoDuration,
};
