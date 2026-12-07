# ---- Stage 1: Build backend & frontend ----
FROM node:22-alpine AS builder
WORKDIR /app

# Install backend dependencies
COPY package.json package-lock.json ./
RUN npm ci

# Install frontend dependencies
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci

# Copy sources and build both backend and React dashboard
COPY tsconfig.json ./
COPY src ./src
COPY web ./web
RUN npm run build

# ---- Stage 2: Production runtime ----
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

# Install production-only backend dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy built backend, built dashboard static assets, and SQL migrations
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/web/dist ./web/dist
COPY drizzle ./drizzle

# Run as non-root user
RUN chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

# Apply Drizzle SQL migrations idempotently, then exec Node as PID 1 for SIGTERM graceful shutdown
CMD ["sh", "-c", "node dist/db/migrate.js && exec node dist/index.js"]
