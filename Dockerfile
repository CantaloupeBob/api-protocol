# syntax=docker/dockerfile:1
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

# One-shot job: applies the Drizzle migrations (needs drizzle-kit, a dev dependency). Used by docker compose.
FROM build AS migrate
CMD ["npx", "drizzle-kit", "migrate"]

FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev
COPY --from=build /app/dist ./dist
# Migration files, so `node dist/db/migrate.js` works in this image (e.g. Railway pre-deploy).
COPY --from=build /app/drizzle ./drizzle
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
