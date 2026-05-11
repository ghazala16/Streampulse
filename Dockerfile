# ─── Stage 1: Dependencies ───────────────────────────────────────────────────
FROM node:20-alpine AS deps

WORKDIR /app

# Install required system dependencies for Prisma
RUN apk add --no-cache openssl libc6-compat

# Install only production dependencies
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force


# ─── Stage 2: Builder ─────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# Install required system dependencies for Prisma
RUN apk add --no-cache openssl libc6-compat

COPY package*.json ./
RUN npm ci

# Copy Prisma schema and generate client
COPY prisma ./prisma
RUN npx prisma generate

# Copy source code
COPY src ./src


# ─── Stage 3: Production ──────────────────────────────────────────────────────
FROM node:20-alpine AS production

# Install runtime dependencies
RUN apk add --no-cache dumb-init openssl libc6-compat

# Create non-root user
RUN addgroup -g 1001 -S nodejs && adduser -S streampulse -u 1001

WORKDIR /app

# Copy dependencies and Prisma client
COPY --from=deps --chown=streampulse:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=streampulse:nodejs /app/node_modules/.prisma ./node_modules/.prisma

# Copy app files
COPY --chown=streampulse:nodejs prisma ./prisma
COPY --chown=streampulse:nodejs src ./src
COPY --chown=streampulse:nodejs package.json ./

# Create logs directory
RUN mkdir -p logs && chown streampulse:nodejs logs

# Switch to non-root user
USER streampulse

EXPOSE 3000

# Proper signal handling
ENTRYPOINT ["dumb-init", "--"]

CMD ["node", "src/index.js"]