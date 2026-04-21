# Copilot Watchdog for CapRover

This tiny container checks the official GitHub Copilot docs and changelog page every few minutes.
If the known "paused" text disappears, it sends a notification.

## Why this approach

GitHub currently states that new Copilot Pro, Pro+, and Student sign-ups are temporarily paused on the official docs page and changelog.
This app watches those official sources instead of scraping random UI buttons.

## Deploy on CapRover

1. Zip this project.
2. In CapRover, create a new app.
3. Deploy the zip.
4. Set environment variables from `.env.example`.
5. Open `/health` to verify the container is working.

The included Dockerfile is set up for CapRover's usual container port expectation and listens on port `80`.

## Recommended notification backend

The simplest is `ntfy`:
- create a topic at `https://ntfy.sh/<your-topic>`
- subscribe on your phone
- set `NTFY_TOPIC_URL`

Telegram also works.

## Environment variables

- `CHECK_INTERVAL_MINUTES`: how often to check, default `15`
- `NTFY_TOPIC_URL`: ntfy topic URL for push notifications
- `TELEGRAM_BOT_TOKEN`: optional Telegram bot token
- `TELEGRAM_CHAT_ID`: optional Telegram chat id

## Health endpoints

- `/` returns current status
- `/health` returns 200 when checks are working, 503 on check errors
