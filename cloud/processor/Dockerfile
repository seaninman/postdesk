FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server/avatar.mjs server/video.mjs ./server/
COPY cloud/processor/processor.mjs ./cloud/processor/
USER node
EXPOSE 8080
CMD ["node", "cloud/processor/processor.mjs"]
