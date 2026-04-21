# Copilot Watchdog for CapRover

This tiny container checks the official GitHub Copilot docs and changelog page every few minutes.
It also uses Playwright to open GitHub's public Copilot plans page and look for subscription-related UI again.
If the known "paused" text disappears or the rendered UI starts showing a real Copilot signup CTA, it sends a notification.

## Why this approach

GitHub currently states that new Copilot Pro, Pro+, and Student sign-ups are temporarily paused on the official docs page and changelog.
This app still watches the official docs and changelog as the stable signal, but it now adds a browser-level check against the public plans page.
That gives you a better signal when GitHub re-enables the subscription flow in the UI.

## Deploy on CapRover

1. Zip this project.
2. In CapRover, create a new app.
3. Deploy the zip.
4. Deploy starts with a working default `NTFY_TOPIC_URL` for `https://ntfy.sh/github-copilot-available`.
5. Override any environment variables in CapRover App Config only if you want different values.
6. Open `/health` to verify the container is working.

The included Dockerfile installs Chromium for Playwright, listens on port `80`, and sets default runtime env values inside the image.
That means a plain CapRover Dockerfile deploy does not need to read `.env.example` in order to get the default ntfy topic.

## Recommended notification backend

The simplest is `ntfy`:
- create a topic at `https://ntfy.sh/<your-topic>`
- subscribe on your phone
- set `NTFY_TOPIC_URL`

Telegram also works.

## Notification checks

On every startup, the service sends a one-time test notification by default.
This is useful right after a CapRover deploy because you immediately see whether the configured notification backend is alive.

For manual testing later, you can also call:

```bash
curl -X POST https://<your-app>/test-notification
```

If you set `TEST_NOTIFICATION_TOKEN`, send it as a header:

```bash
curl -X POST \
  -H 'x-notification-test-token: <your-token>' \
  https://<your-app>/test-notification
```

## How the checks work

The service combines three signals:

- Docs page via HTTP fetch
- Changelog page via HTTP fetch
- Public Copilot plans page via Playwright

The resulting status is:

- `paused`: at least one source still shows a pause phrase
- `available`: the pause phrases are gone and Playwright found a positive Copilot signup CTA
- `maybe_available`: the pause phrases are gone, but the Playwright page did not match a strong CTA yet
- `degraded`: at least one source failed, but the remaining sources did not show a pause
- `error`: every source failed

## Environment variables

- `CHECK_INTERVAL_MINUTES`: how often to check, default `15`
- `COPILOT_DOCS_URL`: official docs page to inspect
- `COPILOT_CHANGELOG_URL`: official changelog page to inspect
- `COPILOT_PLANS_URL`: public GitHub Copilot plans page used by Playwright
- `PLAYWRIGHT_ENABLED`: set to `false` to disable the browser-based check
- `PLAYWRIGHT_NAVIGATION_TIMEOUT_MS`: Playwright navigation timeout, default `30000`
- `PLAYWRIGHT_WAIT_AFTER_LOAD_MS`: optional extra wait after page load, default `1500`
- `PAUSE_PHRASES`: optional comma-separated override for phrases that indicate signups are still blocked
- `PLAYWRIGHT_AVAILABLE_PHRASES`: optional comma-separated override for UI phrases that indicate signup is available again
- `NTFY_TOPIC_URL`: ntfy topic URL for push notifications
- `SEND_STARTUP_NOTIFICATION`: sends one test notification on startup, default `true`
- `TEST_NOTIFICATION_TOKEN`: optional token to protect the manual `/test-notification` endpoint
- `TELEGRAM_BOT_TOKEN`: optional Telegram bot token
- `TELEGRAM_CHAT_ID`: optional Telegram chat id

## Health endpoints

- `/` returns current status plus per-source evidence
- `/health` returns 200 when checks are working, 503 on check errors
- `/test-notification` sends a manual test notification, optionally protected by `TEST_NOTIFICATION_TOKEN`

## Local run note

If you run the service outside Docker, install the browser once after `npm install`:

```bash
npx playwright install chromium
```
