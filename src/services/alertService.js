// src/services/alertService.js
const { prisma } = require('../utils/db');
const { cacheGet, cacheSet } = require('../utils/redis');
const { alertsFired } = require('../utils/metrics');
const logger = require('../utils/logger');

/**
 * Evaluate all active alerts against current metric values.
 * Called by the background job every 30 seconds.
 */
async function evaluateAlerts() {
  const alerts = await prisma.alert.findMany({
    where: { isActive: true },
  });

  await Promise.allSettled(alerts.map(evaluateSingleAlert));
}

async function evaluateSingleAlert(alert) {
  try {
    const { condition } = alert;
    const value = await computeMetricValue(condition);

    const fired = evaluateCondition(value, condition.operator, condition.threshold);

    if (!fired) return;

    // Check cooldown
    const cooldownKey = `sp:alert:cooldown:${alert.id}`;
    const inCooldown = await cacheGet(cooldownKey);
    if (inCooldown) return;

    // Fire the alert
    logger.warn('Alert fired', {
      alertId: alert.id,
      name: alert.name,
      value,
      threshold: condition.threshold,
      operator: condition.operator,
    });

    // Persist firing record
    await prisma.$transaction([
      prisma.alertFiring.create({
        data: {
          alertId: alert.id,
          value,
          threshold: condition.threshold,
        },
      }),
      prisma.alert.update({
        where: { id: alert.id },
        data: {
          lastFiredAt: new Date(),
          fireCount: { increment: 1 },
        },
      }),
    ]);

    // Set cooldown
    await cacheSet(cooldownKey, true, alert.cooldownMins * 60);

    // Deliver to channels
    await deliverToChannels(alert, value);
  } catch (err) {
    logger.error('Failed to evaluate alert', {
      alertId: alert.id,
      error: err.message,
    });
  }
}

function evaluateCondition(value, operator, threshold) {
  switch (operator) {
    case '>':  return value > threshold;
    case '<':  return value < threshold;
    case '>=': return value >= threshold;
    case '<=': return value <= threshold;
    case '==': return value === threshold;
    default:   return false;
  }
}

/**
 * Compute the current value for a metric condition.
 * Metrics: "error_rate", "event_rate", "p95_latency", "failed_login_rate"
 */
async function computeMetricValue(condition) {
  const { metric, window: windowSecs, filters = {} } = condition;
  const since = new Date(Date.now() - windowSecs * 1000);

  const baseWhere = {
    createdAt: { gte: since },
    ...buildFilters(filters),
  };

  switch (metric) {
    case 'error_rate': {
      const [errors, total] = await Promise.all([
        prisma.event.count({ where: { ...baseWhere, severity: { in: ['ERROR', 'CRITICAL'] } } }),
        prisma.event.count({ where: baseWhere }),
      ]);
      return total > 0 ? (errors / total) * 100 : 0;
    }

    case 'event_rate': {
      const count = await prisma.event.count({ where: baseWhere });
      return count / (windowSecs / 60); // events per minute
    }

    case 'failed_login_rate': {
      const [failed, total] = await Promise.all([
        prisma.event.count({ where: { ...baseWhere, type: 'user.login.failed' } }),
        prisma.event.count({ where: { ...baseWhere, type: { startsWith: 'user.login' } } }),
      ]);
      return total > 0 ? (failed / total) * 100 : 0;
    }

    case 'p95_latency': {
      const events = await prisma.event.findMany({
        where: { ...baseWhere, duration: { not: null } },
        select: { duration: true },
        orderBy: { duration: 'asc' },
      });
      if (!events.length) return 0;
      const idx = Math.floor(events.length * 0.95);
      return events[idx]?.duration || 0;
    }

    default:
      logger.warn('Unknown metric in alert condition', { metric });
      return 0;
  }
}

function buildFilters(filters) {
  const where = {};
  if (filters.type) where.type = filters.type;
  if (filters.source) where.source = filters.source;
  if (filters.severity) where.severity = filters.severity;
  return where;
}

async function deliverToChannels(alert, value) {
  const payload = {
    alertId: alert.id,
    name: alert.name,
    description: alert.description,
    firedAt: new Date().toISOString(),
    condition: alert.condition,
    currentValue: value,
    severity: value > alert.condition.threshold * 2 ? 'CRITICAL' : 'WARNING',
  };

  for (const channel of alert.channels) {
    try {
      if (channel.type === 'webhook') {
        await deliverWebhook(channel.url, payload);
        alertsFired.inc({ alert_name: alert.name, channel: 'webhook' });
      }
      // Email channel would be implemented here
    } catch (err) {
      logger.error('Alert delivery failed', {
        alertId: alert.id,
        channel: channel.type,
        error: err.message,
      });
    }
  }
}

async function deliverWebhook(url, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'StreamPulse-Alerting/1.0',
        'X-StreamPulse-Signature': generateSignature(payload),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Webhook responded with ${response.status}`);
    }
  } finally {
    clearTimeout(timeout);
  }
}

function generateSignature(payload) {
  const crypto = require('crypto');
  const secret = process.env.WEBHOOK_SECRET || 'default-secret';
  return crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify(payload))
    .digest('hex');
}

module.exports = { evaluateAlerts, computeMetricValue };
