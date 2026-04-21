import express from 'express';
import { load } from 'cheerio';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT || 3000);
const CHECK_INTERVAL_MINUTES = Math.max(1, Number(process.env.CHECK_INTERVAL_MINUTES || 15));
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const NTFY_TOPIC_URL = process.env.NTFY_TOPIC_URL || 'https://ntfy.sh/github-copilot-available';
const COPILOT_DOCS_URL = process.env.COPILOT_DOCS_URL || 'https://docs.github.com/en/copilot/how-tos/manage-your-account/get-started-with-a-copilot-plan';
const COPILOT_CHANGELOG_URL = process.env.COPILOT_CHANGELOG_URL || 'https://github.blog/changelog/2026-04-20-changes-to-github-copilot-plans-for-individuals/';
const COPILOT_PLANS_URL = process.env.COPILOT_PLANS_URL || 'https://github.com/features/copilot/plans';
const PLAYWRIGHT_ENABLED = (process.env.PLAYWRIGHT_ENABLED || 'true').toLowerCase() !== 'false';
const PLAYWRIGHT_NAVIGATION_TIMEOUT_MS = Math.max(5000, Number(process.env.PLAYWRIGHT_NAVIGATION_TIMEOUT_MS || 30000));
const PLAYWRIGHT_WAIT_AFTER_LOAD_MS = Math.max(0, Number(process.env.PLAYWRIGHT_WAIT_AFTER_LOAD_MS || 1500));
const SEND_STARTUP_NOTIFICATION = (process.env.SEND_STARTUP_NOTIFICATION || 'true').toLowerCase() !== 'false';
const TEST_NOTIFICATION_TOKEN = process.env.TEST_NOTIFICATION_TOKEN || '';
const USER_AGENT = process.env.USER_AGENT || 'copilot-watchdog/1.0 (+CapRover)';
const DEFAULT_PAUSE_PHRASES = [
  'temporarily paused',
  'new sign-ups for copilot pro, copilot pro+, and student plans are temporarily paused',
  'new signups paused for pro, pro+, and student',
  'starting april 20, 2026, new sign-ups for copilot pro, copilot pro+, and student plans are temporarily paused'
];
const DEFAULT_AVAILABLE_PHRASES = [
  'get copilot free',
  'start a free trial',
  'start free trial',
  'get copilot pro',
  'get copilot pro+'
];
const PAUSE_PHRASES = parsePhraseList(process.env.PAUSE_PHRASES, DEFAULT_PAUSE_PHRASES);
const PLAYWRIGHT_AVAILABLE_PHRASES = parsePhraseList(
  process.env.PLAYWRIGHT_AVAILABLE_PHRASES,
  DEFAULT_AVAILABLE_PHRASES
);

let lastStatus = 'unknown';
let lastReason = 'Service just started';
let lastCheckedAt = null;
let lastNotificationKey = null;
let lastSources = [];

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

function parsePhraseList(value, fallback) {
  const phrases = (value || '')
    .split(',')
    .map((item) => normalize(item))
    .filter(Boolean);

  return phrases.length > 0 ? phrases : fallback;
}

function findMatchingPhrase(text, phrases) {
  return phrases.find((phrase) => text.includes(phrase)) || null;
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9' }
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }

  return await res.text();
}

function pageText(html) {
  const $ = load(html);
  $('script, style, noscript').remove();
  return normalize($.text());
}

function buildBrowserText(snapshot) {
  return normalize([
    snapshot.title,
    snapshot.bodyText,
    ...(snapshot.headings || []),
    ...(snapshot.interactiveTexts || [])
  ].join(' '));
}

async function fetchPlaywrightSnapshot(url) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  });

  try {
    const context = await browser.newContext({
      userAgent: USER_AGENT,
      locale: 'en-US'
    });
    const page = await context.newPage();

    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: PLAYWRIGHT_NAVIGATION_TIMEOUT_MS
    });

    try {
      await page.waitForLoadState('networkidle', {
        timeout: Math.min(PLAYWRIGHT_NAVIGATION_TIMEOUT_MS, 5000)
      });
    } catch {
      // Some pages keep background requests open; a stable DOM is good enough for this check.
    }

    if (PLAYWRIGHT_WAIT_AFTER_LOAD_MS > 0) {
      await page.waitForTimeout(PLAYWRIGHT_WAIT_AFTER_LOAD_MS);
    }

    const snapshot = await page.evaluate(() => {
      const readText = (selector) =>
        Array.from(document.querySelectorAll(selector))
          .map((node) => (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);

      return {
        finalUrl: window.location.href,
        title: document.title || '',
        bodyText: document.body?.innerText || '',
        headings: readText('h1, h2, h3').slice(0, 12),
        interactiveTexts: readText('button, [role="button"], a').slice(0, 40)
      };
    });

    await context.close();
    return snapshot;
  } finally {
    await browser.close();
  }
}

async function checkStaticSource(name, url) {
  const text = pageText(await fetchText(url));
  const matchedPausePhrase = findMatchingPhrase(text, PAUSE_PHRASES);

  return {
    name,
    type: 'http',
    url,
    ok: true,
    skipped: false,
    paused: Boolean(matchedPausePhrase),
    available: false,
    matchedPausePhrase,
    matchedAvailablePhrase: null,
    details: matchedPausePhrase ? 'Pause phrase found in source text' : 'No pause phrase found in source text'
  };
}

async function checkPlaywrightSource(name, url) {
  if (!PLAYWRIGHT_ENABLED) {
    return {
      name,
      type: 'playwright',
      url,
      ok: true,
      skipped: true,
      paused: false,
      available: false,
      matchedPausePhrase: null,
      matchedAvailablePhrase: null,
      details: 'Playwright check disabled by PLAYWRIGHT_ENABLED=false'
    };
  }

  const snapshot = await fetchPlaywrightSnapshot(url);
  const text = buildBrowserText(snapshot);
  const matchedPausePhrase = findMatchingPhrase(text, PAUSE_PHRASES);
  const matchedAvailablePhrase = matchedPausePhrase ? null : findMatchingPhrase(text, PLAYWRIGHT_AVAILABLE_PHRASES);

  return {
    name,
    type: 'playwright',
    url,
    ok: true,
    skipped: false,
    paused: Boolean(matchedPausePhrase),
    available: Boolean(matchedAvailablePhrase),
    matchedPausePhrase,
    matchedAvailablePhrase,
    finalUrl: snapshot.finalUrl,
    interactiveSamples: snapshot.interactiveTexts.slice(0, 8),
    details: matchedPausePhrase
      ? 'Pause phrase found in rendered browser page'
      : matchedAvailablePhrase
        ? 'Subscription CTA found in rendered browser page'
        : 'No pause phrase found, but no explicit subscription CTA matched'
  };
}

function summarizeSources(sources) {
  return sources.map((source) => {
    if (!source.ok) {
      return `${source.name}: error`;
    }

    if (source.skipped) {
      return `${source.name}: skipped`;
    }

    if (source.paused) {
      return `${source.name}: paused`;
    }

    if (source.available) {
      return `${source.name}: available`;
    }

    return `${source.name}: clear`;
  });
}

function resolveOverallStatus(sources) {
  const workingSources = sources.filter((source) => source.ok && !source.skipped);
  const failingSources = sources.filter((source) => !source.ok);
  const pausedSources = workingSources.filter((source) => source.paused);
  const availableSources = workingSources.filter((source) => source.available);

  if (workingSources.length === 0) {
    return {
      status: 'error',
      reason: 'All configured checks failed'
    };
  }

  if (pausedSources.length > 0) {
    return {
      status: 'paused',
      reason: `Pause signal still present on ${pausedSources.map((source) => source.name).join(', ')}`
    };
  }

  if (availableSources.length > 0) {
    return {
      status: 'available',
      reason: `Playwright detected a signup CTA on ${availableSources.map((source) => source.name).join(', ')}`
    };
  }

  if (failingSources.length > 0) {
    return {
      status: 'degraded',
      reason: `No pause phrase found, but ${failingSources.length} source check(s) failed`
    };
  }

  return {
    status: 'maybe_available',
    reason: 'Pause phrases disappeared, but no explicit signup CTA matched yet'
  };
}

async function sendTelegram(message) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return false;

  const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: TELEGRAM_CHAT_ID,
      text: message,
      disable_web_page_preview: true
    })
  });

  if (!res.ok) {
    throw new Error(`Telegram notification failed with HTTP ${res.status}`);
  }

  return true;
}

async function sendNtfy(message, title) {
  if (!NTFY_TOPIC_URL) return false;

  const res = await fetch(NTFY_TOPIC_URL, {
    method: 'POST',
    headers: {
      'Title': title,
      'Priority': 'urgent',
      'Tags': 'robot,github,alert'
    },
    body: message
  });

  if (!res.ok) {
    throw new Error(`ntfy notification failed with HTTP ${res.status}`);
  }

  return true;
}

async function sendNotification(message, title) {
  const sent = await Promise.allSettled([
    sendTelegram(message),
    sendNtfy(message, title)
  ]);

  const delivered = sent.some((item) => item.status === 'fulfilled' && item.value === true);

  return {
    delivered,
    results: sent
  };
}

async function notifyAvailable(status, reason, sources) {
  const message = [
    'GitHub Copilot signup status may have changed.',
    `Status: ${status}`,
    `Reason: ${reason}`,
    `Docs: ${COPILOT_DOCS_URL}`,
    `Changelog: ${COPILOT_CHANGELOG_URL}`,
    `Plans UI: ${COPILOT_PLANS_URL}`,
    `Sources: ${summarizeSources(sources).join(' | ')}`
  ].join('\n');

  const title = status === 'available' ? 'Copilot signup looks available' : 'Copilot signup might be back';
  const result = await sendNotification(message, title);

  if (!result.delivered) {
    console.log('[notify] No notification backend configured.');
  }
}

async function notifyStartup() {
  if (!SEND_STARTUP_NOTIFICATION) {
    console.log('[startup] Startup notification disabled.');
    return;
  }

  const startedAt = new Date().toISOString();
  const message = [
    'copilot-watchdog started successfully.',
    `Started at: ${startedAt}`,
    `Check interval: ${CHECK_INTERVAL_MINUTES} minute(s)`,
    `Docs: ${COPILOT_DOCS_URL}`,
    `Changelog: ${COPILOT_CHANGELOG_URL}`,
    `Plans UI: ${COPILOT_PLANS_URL}`
  ].join('\n');

  const result = await sendNotification(message, 'copilot-watchdog startup');
  if (result.delivered) {
    console.log('[startup] Startup notification sent.');
    return;
  }

  console.log('[startup] No notification backend configured for startup notification.');
}

function buildErrorSource(name, url, error) {
  return {
    name,
    type: 'error',
    url,
    ok: false,
    skipped: false,
    paused: false,
    available: false,
    matchedPausePhrase: null,
    matchedAvailablePhrase: null,
    details: error instanceof Error ? error.message : String(error)
  };
}

async function checkStatus() {
  const checkedAt = new Date().toISOString();
  const sourceChecks = [
    { name: 'docs', url: COPILOT_DOCS_URL, run: () => checkStaticSource('docs', COPILOT_DOCS_URL) },
    { name: 'changelog', url: COPILOT_CHANGELOG_URL, run: () => checkStaticSource('changelog', COPILOT_CHANGELOG_URL) },
    { name: 'plans_ui', url: COPILOT_PLANS_URL, run: () => checkPlaywrightSource('plans_ui', COPILOT_PLANS_URL) }
  ];

  try {
    const settled = await Promise.allSettled(sourceChecks.map((check) => check.run()));
    const sources = settled.map((result, index) => (
      result.status === 'fulfilled'
        ? result.value
        : buildErrorSource(sourceChecks[index].name, sourceChecks[index].url, result.reason)
    ));
    const overall = resolveOverallStatus(sources);

    lastCheckedAt = checkedAt;
    lastSources = sources;
    lastStatus = overall.status;
    lastReason = overall.reason;
    console.log(`[${checkedAt}] Status: ${lastStatus} (${lastReason})`);

    if (lastStatus === 'paused' || lastStatus === 'error') {
      lastNotificationKey = null;
      return;
    }

    const notificationKey = `${checkedAt.slice(0, 13)}|${lastStatus}|${lastReason}`;
    if (lastNotificationKey !== notificationKey) {
      lastNotificationKey = notificationKey;
      await notifyAvailable(lastStatus, lastReason, sources);
    }
  } catch (error) {
    lastCheckedAt = checkedAt;
    lastSources = [];
    lastStatus = 'error';
    lastReason = error instanceof Error ? error.message : String(error);
    console.error(`[${checkedAt}] Check failed:`, error);
  }
}

const app = express();

function isTestNotificationAuthorized(req) {
  if (!TEST_NOTIFICATION_TOKEN) {
    return true;
  }

  return req.get('x-notification-test-token') === TEST_NOTIFICATION_TOKEN;
}

app.get('/', (_req, res) => {
  res.json({
    service: 'copilot-watchdog',
    status: lastStatus,
    reason: lastReason,
    lastCheckedAt,
    checkIntervalMinutes: CHECK_INTERVAL_MINUTES,
    docsUrl: COPILOT_DOCS_URL,
    changelogUrl: COPILOT_CHANGELOG_URL,
    plansUrl: COPILOT_PLANS_URL,
    sources: lastSources
  });
});

app.get('/health', (_req, res) => {
  const ok = lastStatus !== 'error';
  res.status(ok ? 200 : 503).json({
    ok,
    status: lastStatus,
    reason: lastReason,
    lastCheckedAt,
    sources: lastSources
  });
});

app.post('/test-notification', async (req, res) => {
  if (!isTestNotificationAuthorized(req)) {
    res.status(401).json({
      ok: false,
      error: 'Unauthorized'
    });
    return;
  }

  try {
    const requestedAt = new Date().toISOString();
    const message = [
      'Manual notification test from copilot-watchdog.',
      `Requested at: ${requestedAt}`,
      `Current status: ${lastStatus}`,
      `Reason: ${lastReason}`
    ].join('\n');
    const result = await sendNotification(message, 'copilot-watchdog test');

    res.status(result.delivered ? 200 : 503).json({
      ok: result.delivered,
      requestedAt,
      status: lastStatus,
      reason: lastReason,
      configured: {
        ntfy: Boolean(NTFY_TOPIC_URL),
        telegram: Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID)
      }
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    });
  }
});

app.listen(PORT, () => {
  console.log(`copilot-watchdog listening on port ${PORT}`);
  void notifyStartup();
  void checkStatus();
  setInterval(() => void checkStatus(), CHECK_INTERVAL_MINUTES * 60 * 1000);
});
