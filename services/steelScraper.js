const { chromium } = require('playwright-core');

async function fetchRenderedHtml(url) {
  if (!process.env.STEEL_API_KEY) {
    throw new Error('STEEL_API_KEY is not configured');
  }

  const Steel = await loadSteel();
  const client = new Steel({ steelAPIKey: process.env.STEEL_API_KEY });
  const session = await client.sessions.create({
    useProxy: process.env.STEEL_USE_PROXY === 'true',
    solveCaptcha: process.env.STEEL_SOLVE_CAPTCHA !== 'false',
    timeout: Number(process.env.STEEL_SESSION_TIMEOUT_MS || 300000),
  });

  let browser;
  try {
    browser = await chromium.connectOverCDP(
      `wss://connect.steel.dev?apiKey=${encodeURIComponent(process.env.STEEL_API_KEY)}&sessionId=${encodeURIComponent(session.id)}`,
    );

    const context = browser.contexts()[0] || await browser.newContext();
    const page = context.pages()[0] || await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: Number(process.env.STEEL_PAGE_TIMEOUT_MS || 60000) });
    await page.waitForLoadState('networkidle', { timeout: Number(process.env.STEEL_IDLE_TIMEOUT_MS || 12000) }).catch(() => {});
    return await page.content();
  } finally {
    if (browser) await browser.close().catch(() => {});
    await client.sessions.release(session.id).catch(() => {});
  }
}

async function loadSteel() {
  const mod = await import('steel-sdk');
  return mod.default || mod.Steel || mod;
}

module.exports = {
  fetchRenderedHtml,
};
