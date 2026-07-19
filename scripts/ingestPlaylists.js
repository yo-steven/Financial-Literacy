require('dotenv').config();

const initSchema = require('../db/schema');
const { ingestPlaylist } = require('../services/youtubeIngest');

async function main() {
  initSchema();

  const playlists = parseList(process.env.YOUTUBE_PLAYLIST_URLS || process.env.YOUTUBE_PLAYLIST_URL || '');
  if (playlists.length === 0) {
    throw new Error('Set YOUTUBE_PLAYLIST_URLS in .env with one or more comma-separated YouTube playlist URLs.');
  }

  for (const playlistUrl of playlists) {
    console.log(`[ingest] Starting ${playlistUrl}`);
    await ingestPlaylist(playlistUrl, (event) => {
      const label = event.error ? `ERROR: ${event.error}` : event.step;
      console.log(`[ingest] ${event.progress || 0}% ${label}`);
    });
    console.log(`[ingest] Finished ${playlistUrl}`);
  }
}

function parseList(value) {
  return String(value)
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
