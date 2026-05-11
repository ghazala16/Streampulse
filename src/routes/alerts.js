// src/routes/alerts.js
const express = require('express');
const router = express.Router();
const { prisma } = require('../utils/db');
const { validate, schemas } = require('../middleware/validate');
const { requireScope } = require('../middleware/auth');
const { computeMetricValue } = require('../services/alertService');

/**
 * POST /api/alerts
 * Create a new alert rule
 */
router.post(
  '/',
  requireScope('alerts:manage'),
  validate(schemas.createAlert),
  async (req, res) => {
    const alert = await prisma.alert.create({
      data: req.body,
    });
    return res.status(201).json(alert);
  }
);

/**
 * GET /api/alerts
 * List alert rules with recent firing history
 */
router.get('/', requireScope('alerts:manage'), async (req, res) => {
  const alerts = await prisma.alert.findMany({
    orderBy: { createdAt: 'desc' },
    include: {
      firings: {
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { value: true, threshold: true, resolvedAt: true, createdAt: true },
      },
    },
  });
  return res.json({ data: alerts, total: alerts.length });
});

/**
 * GET /api/alerts/:id/preview
 * Preview what the current metric value is for an alert condition
 */
router.get('/:id/preview', requireScope('alerts:manage'), async (req, res) => {
  const alert = await prisma.alert.findUnique({ where: { id: req.params.id } });
  if (!alert) return res.status(404).json({ error: 'Alert not found' });

  const currentValue = await computeMetricValue(alert.condition);
  const { operator, threshold } = alert.condition;

  const wouldFire = evaluateCondition(currentValue, operator, threshold);

  return res.json({
    alertId: alert.id,
    name: alert.name,
    currentValue,
    threshold,
    operator,
    wouldFire,
    lastFiredAt: alert.lastFiredAt,
    fireCount: alert.fireCount,
  });
});

/**
 * PATCH /api/alerts/:id
 * Update (enable/disable) an alert
 */
router.patch('/:id', requireScope('alerts:manage'), async (req, res) => {
  const { isActive } = req.body;
  const alert = await prisma.alert.update({
    where: { id: req.params.id },
    data: { isActive },
  });
  return res.json(alert);
});

/**
 * DELETE /api/alerts/:id
 * Delete an alert rule
 */
router.delete('/:id', requireScope('alerts:manage'), async (req, res) => {
  await prisma.alert.delete({ where: { id: req.params.id } });
  return res.json({ message: 'Alert deleted' });
});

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

module.exports = router;
