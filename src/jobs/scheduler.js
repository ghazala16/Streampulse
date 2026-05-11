// src/jobs/scheduler.js
const { evaluateAlerts } = require('../services/alertService');
const { activeApiKeys, eventsStoredTotal } = require('../utils/metrics');
const { prisma } = require('../utils/db');
const logger = require('../utils/logger');

const jobs = [];

function startJobs() {
  // ── Alert Evaluation: every 30 seconds ────────────────────────────────────
  jobs.push(
    setInterval(async () => {
      try {
        await evaluateAlerts();
      } catch (err) {
        logger.error('Alert evaluation job failed', { error: err.message });
      }
    }, 30_000)
  );

  // ── Business Metrics Refresh: every 60 seconds ────────────────────────────
  jobs.push(
    setInterval(async () => {
      try {
        const [keyCount, eventCount] = await Promise.all([
          prisma.apiKey.count({ where: { isActive: true } }),
          prisma.event.count(),
        ]);
        activeApiKeys.set(keyCount);
        eventsStoredTotal.set(eventCount);
      } catch (err) {
        logger.error('Metrics refresh job failed', { error: err.message });
      }
    }, 60_000)
  );

  // ── Old Log Cleanup: every 24 hours (keep 90 days of audit logs) ──────────
  jobs.push(
    setInterval(async () => {
      try {
        const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
        const { count } = await prisma.auditLog.deleteMany({
          where: { createdAt: { lt: cutoff } },
        });
        if (count > 0) {
          logger.info('Pruned old audit logs', { count, cutoff });
        }
      } catch (err) {
        logger.error('Audit log cleanup job failed', { error: err.message });
      }
    }, 24 * 60 * 60_000)
  );

  logger.info('Background jobs started', { jobCount: jobs.length });
}

function stopJobs() {
  jobs.forEach(clearInterval);
  logger.info('Background jobs stopped');
}

module.exports = { startJobs, stopJobs };
