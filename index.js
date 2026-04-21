import express from 'express';
import { load } from 'cheerio';

const PORT = Number(process.env.PORT || 3000);
const CHECK_INTERVAL_MINUTES = Math.max(1, Number(process.env.CHECK_INTERVAL_MINUTES || 15));
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const NTFY_TOPIC_URL = process.env.NTFY_TOPIC_URL || '';
const COPILOT_DOCS_URL = process.env.COPILOT_DOCS_URL || 'https://docs.github.com/en/copilot/how-tos/manage-your-account/get-started-with-a-copilot-plan';
const COPILOT_CHANGELOG_URL = process.env.COPILOT_CHANGELOG_URL || 'https://github.blog/changelog/2026-04-20-changes-to-github-copilot-plans-for-individuals/';
const USER_AGENT = process.env.USER_AGENT || 'copilot-watchdog/1.0 (+CapRover)';
const KEY_PHRASES = [
  'new sign-ups for copilot pro, copilot pro+, and student plans are temporarily paused',
  'new signups paused for pro, pro+, and student',
  'starting april 20, 2026, new sign-ups for copilot pro, copilot pro+, and student plans are temporarily paused'
];

let lastStatus = 'unknown';
let lastReason = 'Service just started';
let lastCheckedAt = null;
let lastNotificationKey = null;

function normalize(text) {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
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

function detectPausedStatus(...texts) {
  const combined = normalize(texts.join(' '));
  return KEY_PHRASES.some((phrase) => combined.includes(phrase));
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

async function notifyAvailable(reason) {
  const message = [
    'GitHub Copilot signup status may have changed.',
    'The pause text was NOT detected anymore on the official pages.',
    `Reason: ${reason}`,
    `Docs: ${COPILOT_DOCS_URL}`,
    `Changelog: ${COPILOT_CHANGELOG_URL}`
  ].join('\n');

  const title = 'Copilot signup might be back';
  const sent = await Promise.allSettled([
    sendTelegram(message),
    sendNtfy(message, title)
  ]);

  const successful = sent.some((x) => x.status === 'fulfilled' && x.value === true);
  if (!successful) {
    console.log('[notify] No notification backend configured.');
  }
}

async function checkStatus() {
  const checkedAt = new Date().toISOString();
  try {
    const [docsHtml, changelogHtml] = await Promise.all([
      fetchText(COPILOT_DOCS_URL),
      fetchText(COPILOT_CHANGELOG_URL)
    ]);

    const docsText = pageText(docsHtml);
    const changelogText = pageText(changelogHtml);
    const paused = detectPausedStatus(docsText, changelogText);

    lastCheckedAt = checkedAt;

    if (paused) {
      lastStatus = 'paused';
      lastReason = 'Pause text still present on official GitHub pages';
      lastNotificationKey = null;
      console.log(`[${checkedAt}] Status: paused`);
      return;
    }

    lastStatus = 'maybe_available';
    lastReason = 'Pause text disappeared from official GitHub pages';
    console.log(`[${checkedAt}] Status: maybe_available`);

    const notificationKey = `${checkedAt.slice(0, 13)}|${lastStatus}`;
    if (lastNotificationKey !== notificationKey) {
      lastNotificationKey = notificationKey;
      await notifyAvailable(lastReason);
    }
  } catch (error) {
    lastCheckedAt = checkedAt;
    lastStatus = 'error';
    lastReason = error instanceof Error ? error.message : String(error);
    console.error(`[${checkedAt}] Check failed:`, error);
  }
}

const app = express();

app.get('/', (_req, res) => {
  res.json({
    service: 'copilot-watchdog',
    status: lastStatus,
    reason: lastReason,
    lastCheckedAt,
    checkIntervalMinutes: CHECK_INTERVAL_MINUTES,
    docsUrl: COPILOT_DOCS_URL,
    changelogUrl: COPILOT_CHANGELOG_URL
  });
});

app.get('/health', (_req, res) => {
  const ok = lastStatus !== 'error';
  res.status(ok ? 200 : 503).json({
    ok,
    status: lastStatus,
    reason: lastReason,
    lastCheckedAt
  });
});

app.listen(PORT, () => {
  console.log(`copilot-watchdog listening on port ${PORT}`);
  void checkStatus();
  setInterval(() => void checkStatus(), CHECK_INTERVAL_MINUTES * 60 * 1000);
});
