// src/routes/events.js
const express = require('express');
const router = express.Router();
const { prisma } = require('../utils/db');
const { validate, schemas } = require('../middleware/validate');
const { requireScope } = require('../middleware/auth');
const { trackEventWindow } = require('../utils/redis');
const { analyzeLoginEvent } = require('../services/anomalyDetector');
const { eventsIngestedTotal, eventsBatchSize, eventProcessingDuration } = require('../utils/metrics');
const logger = require('../utils/logger');

/**
 * POST /api/events
 * Ingest a single event
 */
router.post(
  '/',
  requireScope('events:write'),
  validate(schemas.event),
  async (req, res) => {
    const end = eventProcessingDuration.startTimer();
    try {
      const event = await createEvent(req.body, req.apiKey, req);
      end();

      return res.status(201).json({
        id: event.id,
        type: event.type,
        createdAt: event.createdAt,
        anomalies: event._anomalies,
      });
    } catch (err) {
      end();
      logger.error('Event ingestion failed', { error: err.message, body: req.body });
      return res.status(500).json({ error: 'Failed to ingest event' });
    }
  }
);

/**
 * POST /api/events/batch
 * Ingest up to 500 events in a single request
 */
router.post(
  '/batch',
  requireScope('events:write'),
  validate(schemas.batchEvents),
  async (req, res) => {
    const end = eventProcessingDuration.startTimer();
    const { events } = req.body;
    eventsBatchSize.observe(events.length);

    try {
      const results = await Promise.allSettled(
        events.map((e) => createEvent(e, req.apiKey, req))
      );
      end();

      const succeeded = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
      const failed = results.filter((r) => r.status === 'rejected');

      return res.status(207).json({
        processed: succeeded.length,
        failed: failed.length,
        events: succeeded.map((e) => ({ id: e.id, type: e.type })),
        errors: failed.map((f) => ({ reason: f.reason?.message })),
      });
    } catch (err) {
      end();
      return res.status(500).json({ error: 'Batch ingestion failed' });
    }
  }
);

/**
 * GET /api/events
 * List events with filtering and pagination
 */
router.get(
  '/',
  requireScope('events:read'),
  validate(schemas.queryParams, 'query'),
  async (req, res) => {
    const { from, to, type, source, severity, userId, limit, offset } = req.validatedQuery;

    const where = { apiKeyId: req.apiKey.id };
    if (from || to) where.createdAt = {};
    if (from) where.createdAt.gte = from;
    if (to) where.createdAt.lte = to;
    if (type) where.type = { contains: type };
    if (source) where.source = source;
    if (severity) where.severity = severity;
    if (userId) where.userId = userId;

    const [events, total] = await Promise.all([
      prisma.event.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        select: {
          id: true, type: true, source: true, severity: true,
          userId: true, duration: true, statusCode: true, createdAt: true,
          payload: true,
        },
      }),
      prisma.event.count({ where }),
    ]);

    return res.json({
      data: events,
      pagination: { total, limit, offset, hasMore: offset + events.length < total },
    });
  }
);

/**
 * GET /api/events/:id
 * Get a single event by ID
 */
router.get('/:id', requireScope('events:read'), async (req, res) => {
  const event = await prisma.event.findUnique({
    where: { id: req.params.id },
  });

  if (!event || event.apiKeyId !== req.apiKey.id) {
    return res.status(404).json({ error: 'Event not found' });
  }

  return res.json(event);
});

// ─── Internal helper ──────────────────────────────────────────────────────────

async function createEvent(body, apiKey, req) {
  const isLoginEvent = body.type.startsWith('user.login');

  const data = {
    ...body,
    apiKeyId: apiKey.id,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent']?.substring(0, 255),
  };

  const event = await prisma.event.create({ data });

  // Instrument metrics
  eventsIngestedTotal.inc({
    event_type: body.type,
    source: body.source,
    severity: body.severity || 'INFO',
  });

  // Track in Redis time-series window for real-time analytics
  await trackEventWindow(body.type, body.source).catch(() => {});

  // Run anomaly detection for login events
  let anomalies = [];
  if (isLoginEvent) {
    anomalies = await analyzeLoginEvent({ ...event, ipAddress: req.ip }).catch(() => []);

    // If anomalies detected, re-save event with elevated severity
    if (anomalies.some((a) => a.severity === 'CRITICAL')) {
      await prisma.event.update({
        where: { id: event.id },
        data: { severity: 'CRITICAL' },
      });
    }
  }

  logger.info('Event ingested', {
    eventId: event.id,
    type: event.type,
    source: event.source,
    anomalies: anomalies.length,
  });

  return { ...event, _anomalies: anomalies };
}

module.exports = router;
