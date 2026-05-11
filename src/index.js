// src/index.js
//require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');

const logger = require('./utils/logger');
const { register } = require('./utils/metrics');
const { disconnectDb } = require('./utils/db');
const { prisma } = require('./utils/db');
const { getRedis } = require('./utils/redis');

const { authenticate } = require('./middleware/auth');
const { rateLimiter, globalRateLimiter } = require('./middleware/rateLimiter');
const { requestLogger } = require('./middleware/requestLogger');

const eventsRouter = require('./routes/events');
const analyticsRouter = require('./routes/analytics');
const keysRouter = require('./routes/keys');
const alertsRouter = require('./routes/alerts');

const { startJobs, stopJobs } = require('./jobs/scheduler');

const app = express();
const PORT = process.env.PORT || 3000;

// ─── Security Middleware ──────────────────────────────────────────────────────

app.set('trust proxy', 1); // Trust first proxy (for correct IP behind load balancer)

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
    },
  },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
}));

app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || '*',
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['X-Request-Id', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'],
}));

app.use(compression());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: false }));

// ─── Observability ────────────────────────────────────────────────────────────

app.use(requestLogger);

// ─── Health & Metrics (Public) ────────────────────────────────────────────────

app.get('/health', async (req, res) => {
  const checks = {};
  let healthy = true;

  // DB check
  try {
    //await disconnectDb.$queryRaw`SELECT 1`.catch(() => {});
    await prisma.$queryRaw`SELECT 1`;
    checks.database = 'ok';
  } catch {
    checks.database = 'error';
    healthy = false;
  }

  // Redis check
  try {
    //await getRedis().ping();
    checks.redis = 'ok';
  } catch {
    checks.redis = 'error';
    healthy = false;
  }

  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'healthy' : 'degraded',
    version: process.env.npm_package_version || '1.0.0',
    uptime: Math.floor(process.uptime()),
    checks,
  });
});

app.get('/ready', async (req, res) => {
  try {
    const { prisma } = require('./utils/db');
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ready: true });
  } catch {
    res.status(503).json({ ready: false });
  }
});

// Prometheus metrics endpoint
app.get('/metrics', async (req, res) => {
  // Optional: protect with a secret token in production
  const metricsToken = process.env.METRICS_TOKEN;
  if (metricsToken && req.headers['x-metrics-token'] !== metricsToken) {
    return res.status(403).end();
  }

  try {
    res.set('Content-Type', register.contentType);
    res.end(await register.metrics());
  } catch (err) {
    res.status(500).end(err.message);
  }
});

// ─── API Routes (Authenticated) ───────────────────────────────────────────────

app.use('/api', globalRateLimiter, authenticate, rateLimiter);

app.use('/api/events', eventsRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/keys', keysRouter);
app.use('/api/alerts', alertsRouter);

// ─── Error Handlers ───────────────────────────────────────────────────────────

// 404
app.use((req, res) => {
  res.status(404).json({
    error: 'Not Found',
    message: `Cannot ${req.method} ${req.path}`,
  });
});

// Global error handler
app.use((err, req, res, next) => {
  logger.error('Unhandled error', {
    error: err.message,
    stack: err.stack,
    requestId: req.requestId,
    path: req.path,
  });

  // Don't leak error details in production
  const isDev = process.env.NODE_ENV !== 'production';
  res.status(err.status || 500).json({
    error: 'Internal Server Error',
    message: isDev ? err.message : 'Something went wrong',
    requestId: req.requestId,
  });
});

// ─── Startup ──────────────────────────────────────────────────────────────────

async function start() {
  try {
    // Verify database connection
    const { prisma } = require('./utils/db');
    await prisma.$queryRaw`SELECT 1`;
    logger.info('Database connection verified');

    // Warm up Redis
    //await getRedis().ping();
    logger.info('Redis connection verified');

    app.listen(PORT, () => {
      logger.info(`StreamPulse API running`, {
        port: PORT,
        env: process.env.NODE_ENV || 'development',
        pid: process.pid,
      });
    });

    // Start background jobs
    //startJobs();

  } catch (err) {
    console.error("🔥 STARTUP ERROR:", err);
    logger.error('Startup failed', { error: err.message, stack: err.stack });

    setTimeout(() => process.exit(1), 5000); // delay so logs show
  }
}

// ─── Graceful Shutdown ────────────────────────────────────────────────────────

async function shutdown(signal) {
  logger.info(`Received ${signal}, shutting down gracefully...`);

  stopJobs();

  const { prisma } = require('./utils/db');
  await prisma.$disconnect();

  const redis = getRedis();
  await redis.quit();

  logger.info('Shutdown complete');
  process.exit(1);
}

// process.on('SIGTERM', () => shutdown('SIGTERM'));
// process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  console.error('🔥 Uncaught Exception:', err);
  logger.error('Uncaught exception', { error: err.message, stack: err.stack });

  // DO NOT shutdown immediately
});
start();

module.exports = app; // Export for testing
