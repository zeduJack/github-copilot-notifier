FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev
RUN npx playwright install --with-deps chromium

COPY index.js ./

ENV NODE_ENV=production
ENV PORT=80
ENV NTFY_TOPIC_URL=https://ntfy.sh/github-copilot-available
ENV SEND_STARTUP_NOTIFICATION=true

# CapRover convention: the container should listen on port 80.
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then((res) => process.exit(res.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
