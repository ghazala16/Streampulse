// src/middleware/requestLogger.js
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const { prisma } = require('../utils/db');
const {
  httpRequestDuration,
  httpRequestTotal,
  httpRequestsInFlight,
} = require('../utils/metrics');

// Routes that should be persisted as audit logs in PostgreSQL
const AUDIT_ROUTES = ['/api/events', '/api/keys', '/api/alerts'];

function shouldAudit(path) {
  return AUDIT_ROUTES.some((r) => path.startsWith(r));
}

function requestLogger(req, res, next) {
  const requestId = uuidv4();
  const startTime = process.hrtime.bigint();

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  httpRequestsInFlight.inc();

  // Capture response end
  const originalEnd = res.end.bind(res);
  res.end = function (...args) {
    const durationNs = process.hrtime.bigint() - startTime;
    const durationSec = Number(durationNs) / 1e9;
    const durationMs = Math.round(Number(durationNs) / 1e6);

    httpRequestsInFlight.dec();

    // Normalize route for metrics (e.g. /api/events/uuid -> /api/events/:id)
    const route = normalizeRoute(req.path);
    const labels = { method: req.method, route, status_code: res.statusCode };

    httpRequestDuration.observe(labels, durationSec);
    httpRequestTotal.inc(labels);

    // Structured log
    const logPayload = {
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      duration_ms: durationMs,
      ip: req.ip,
      keyPrefix: req.apiKey?.prefix,
      userAgent: req.headers['user-agent'],
    };

    if (res.statusCode >= 500) {
      logger.error('Request failed', logPayload);
    } else if (res.statusCode >= 400) {
      logger.warn('Request client error', logPayload);
    } else {
      logger.info('Request completed', logPayload);
    }

    // Async audit log to PostgreSQL (fire-and-forget)
    if (shouldAudit(req.path) && req.apiKey) {
      persistAuditLog({
        action: `${req.method}:${route}`,
        resource: route,
        resourceId: req.params?.id,
        details: {
          requestId,
          statusCode: res.statusCode,
          duration_ms: durationMs,
          ip: req.ip,
        },
        ipAddress: req.ip,
        apiKeyId: req.apiKey?.id,
      }).catch((err) =>
        logger.error('Failed to persist audit log', { error: err.message })
      );
    }

    return originalEnd(...args);
  };

  next();
}

async function persistAuditLog(data) {
  await prisma.auditLog.create({ data });
}

function normalizeRoute(path) {
  // Replace UUIDs and numeric IDs with :id placeholder
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/\d+/g, '/:id');
}

module.exports = { requestLogger };
