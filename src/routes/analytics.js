// src/routes/analytics.js
const express = require('express');
const router = express.Router();
const { prisma } = require('../utils/db');
const { cacheGet, cacheSet } = require('../utils/redis');
const { requireScope } = require('../middleware/auth');
const { validate, schemas } = require('../middleware/validate');
const { getAnomalyStats } = require('../services/anomalyDetector');

const ANALYTICS_CACHE_TTL = 60; // 1 minute

// ─── Overview Dashboard ───────────────────────────────────────────────────────

/**
 * GET /api/analytics/overview
 * High-level stats for the dashboard
 */
router.get('/overview', requireScope('analytics:read'), async (req, res) => {
  const windowHours = parseInt(req.query.hours) || 24;
  const cacheKey = `analytics:overview:${req.apiKey.id}:${windowHours}h`;

  const cached = await cacheGet(cacheKey).catch(() => null);
  if (cached) return res.json({ ...cached, cached: true });

  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const prevSince = new Date(Date.now() - windowHours * 2 * 60 * 60 * 1000);

  const where = { apiKeyId: req.apiKey.id, createdAt: { gte: since } };
  const prevWhere = { apiKeyId: req.apiKey.id, createdAt: { gte: prevSince, lt: since } };

  const [
    totalEvents, prevTotal,
    errorEvents, prevErrors,
    uniqueSources,
    uniqueUsers,
    avgDuration,
    anomalyStats,
    severityBreakdown,
  ] = await Promise.all([
    prisma.event.count({ where }),
    prisma.event.count({ where: prevWhere }),
    prisma.event.count({ where: { ...where, severity: { in: ['ERROR', 'CRITICAL'] } } }),
    prisma.event.count({ where: { ...prevWhere, severity: { in: ['ERROR', 'CRITICAL'] } } }),
    prisma.event.groupBy({ by: ['source'], where, _count: true }),
    prisma.event.findMany({ where: { ...where, userId: { not: null } }, select: { userId: true }, distinct: ['userId'] }),
    prisma.event.aggregate({ _avg: { duration: true }, where: { ...where, duration: { not: null } } }),
    getAnomalyStats(windowHours),
    prisma.event.groupBy({ by: ['severity'], where, _count: { id: true }, orderBy: { _count: { id: 'desc' } } }),
  ]);

  const errorRate = totalEvents > 0 ? ((errorEvents / totalEvents) * 100).toFixed(2) : 0;
  const prevErrorRate = prevTotal > 0 ? ((prevErrors / prevTotal) * 100).toFixed(2) : 0;

  const result = {
    window: `${windowHours}h`,
    events: {
      total: totalEvents,
      delta: totalEvents - prevTotal,
      deltaPercent: prevTotal > 0 ? (((totalEvents - prevTotal) / prevTotal) * 100).toFixed(1) : null,
    },
    errors: {
      total: errorEvents,
      rate: parseFloat(errorRate),
      prevRate: parseFloat(prevErrorRate),
      trend: errorRate > prevErrorRate ? 'up' : 'down',
    },
    sources: {
      count: uniqueSources.length,
      list: uniqueSources.map((s) => ({ source: s.source, events: s._count })),
    },
    users: {
      active: uniqueUsers.length,
    },
    performance: {
      avgDurationMs: Math.round(avgDuration._avg.duration || 0),
    },
    anomalies: anomalyStats,
    severity: severityBreakdown.map((s) => ({
      severity: s.severity,
      count: s._count.id,
    })),
    generatedAt: new Date().toISOString(),
  };

  await cacheSet(cacheKey, result, ANALYTICS_CACHE_TTL).catch(() => {});
  res.json(result);
});

// ─── Time-Series ──────────────────────────────────────────────────────────────

/**
 * GET /api/analytics/timeseries
 * Event counts bucketed by time for trend charts
 */
router.get(
  '/timeseries',
  requireScope('analytics:read'),
  validate(schemas.queryParams, 'query'),
  async (req, res) => {
    const { from, to, type, source, granularity, severity } = req.validatedQuery;
    const start = from || new Date(Date.now() - 24 * 60 * 60 * 1000);
    const end = to || new Date();

    const cacheKey = `analytics:ts:${req.apiKey.id}:${granularity}:${start.getTime()}:${end.getTime()}:${type}:${source}`;
    const cached = await cacheGet(cacheKey).catch(() => null);
    if (cached) return res.json({ ...cached, cached: true });

    // Use raw SQL for time bucketing (PostgreSQL date_trunc)
    const interval = granularity === 'minute' ? 'minute' : granularity === 'day' ? 'day' : 'hour';

    const typeFilter = type ? `AND e.type ILIKE '%${type.replace(/'/g, '')}%'` : '';
    const sourceFilter = source ? `AND e.source = '${source.replace(/'/g, '')}'` : '';
    const severityFilter = severity ? `AND e.severity = '${severity}'` : '';

    const rows = await prisma.$queryRawUnsafe(`
      SELECT
        date_trunc('${interval}', e."createdAt") AS bucket,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE e.severity IN ('ERROR', 'CRITICAL')) AS errors,
        AVG(e.duration) FILTER (WHERE e.duration IS NOT NULL) AS avg_duration,
        COUNT(DISTINCT e."userId") AS unique_users
      FROM events e
      WHERE e."apiKeyId" = $1
        AND e."createdAt" >= $2
        AND e."createdAt" <= $3
        ${typeFilter}
        ${sourceFilter}
        ${severityFilter}
      GROUP BY bucket
      ORDER BY bucket ASC
    `, req.apiKey.id, start, end);

    const series = rows.map((r) => ({
      time: r.bucket,
      total: parseInt(r.total),
      errors: parseInt(r.errors),
      avgDuration: r.avg_duration ? Math.round(parseFloat(r.avg_duration)) : null,
      uniqueUsers: parseInt(r.unique_users),
    }));

    const result = { granularity, from: start, to: end, series };
    await cacheSet(cacheKey, result, ANALYTICS_CACHE_TTL).catch(() => {});
    res.json(result);
  }
);

// ─── Top Events ───────────────────────────────────────────────────────────────

/**
 * GET /api/analytics/top-events
 * Most frequent event types in the window
 */
router.get('/top-events', requireScope('analytics:read'), async (req, res) => {
  const windowHours = parseInt(req.query.hours) || 24;
  const limit = Math.min(parseInt(req.query.limit) || 10, 50);
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const rows = await prisma.event.groupBy({
    by: ['type', 'source'],
    where: { apiKeyId: req.apiKey.id, createdAt: { gte: since } },
    _count: { id: true },
    _avg: { duration: true },
    orderBy: { _count: { id: 'desc' } },
    take: limit,
  });

  res.json({
    window: `${windowHours}h`,
    events: rows.map((r) => ({
      type: r.type,
      source: r.source,
      count: r._count.id,
      avgDuration: r._avg.duration ? Math.round(r._avg.duration) : null,
    })),
  });
});

// ─── Error Analysis ───────────────────────────────────────────────────────────

/**
 * GET /api/analytics/errors
 * Error breakdown with trend data
 */
router.get('/errors', requireScope('analytics:read'), async (req, res) => {
  const windowHours = parseInt(req.query.hours) || 24;
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const where = {
    apiKeyId: req.apiKey.id,
    createdAt: { gte: since },
    severity: { in: ['ERROR', 'CRITICAL'] },
  };

  const [bySource, byType, recent] = await Promise.all([
    prisma.event.groupBy({
      by: ['source'],
      where,
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 10,
    }),
    prisma.event.groupBy({
      by: ['type'],
      where,
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 10,
    }),
    prisma.event.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, type: true, source: true, severity: true, payload: true, createdAt: true },
    }),
  ]);

  res.json({
    window: `${windowHours}h`,
    bySource: bySource.map((r) => ({ source: r.source, count: r._count.id })),
    byType: byType.map((r) => ({ type: r.type, count: r._count.id })),
    recent,
  });
});

// ─── Login Analytics ──────────────────────────────────────────────────────────

/**
 * GET /api/analytics/logins
 * Login success/failure rates and anomaly counts
 */
router.get('/logins', requireScope('analytics:read'), async (req, res) => {
  const windowHours = parseInt(req.query.hours) || 24;
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  const where = { apiKeyId: req.apiKey.id, createdAt: { gte: since } };

  const [success, failed, critical, topFailIps] = await Promise.all([
    prisma.event.count({ where: { ...where, type: 'user.login.success' } }),
    prisma.event.count({ where: { ...where, type: 'user.login.failed' } }),
    prisma.event.count({ where: { ...where, type: { startsWith: 'user.login' }, severity: 'CRITICAL' } }),
    prisma.$queryRaw`
      SELECT "ipAddress", COUNT(*) as count
      FROM events
      WHERE "apiKeyId" = ${req.apiKey.id}
        AND type = 'user.login.failed'
        AND "createdAt" >= ${since}
        AND "ipAddress" IS NOT NULL
      GROUP BY "ipAddress"
      ORDER BY count DESC
      LIMIT 10
    `,
  ]);

  const total = success + failed;
  res.json({
    window: `${windowHours}h`,
    total,
    success,
    failed,
    successRate: total > 0 ? ((success / total) * 100).toFixed(1) : 0,
    failureRate: total > 0 ? ((failed / total) * 100).toFixed(1) : 0,
    criticalAnomalies: critical,
    topFailingIps: topFailIps,
  });
});

module.exports = router;
