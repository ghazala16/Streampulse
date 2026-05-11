// src/services/anomalyDetector.js
const { getRedis, countEventWindow } = require('../utils/redis');
const { prisma } = require('../utils/db');
const { anomaliesDetected } = require('../utils/metrics');
const logger = require('../utils/logger');
const { sendAlertEmail } = require('./emailService');

// ─── Detection Rules ──────────────────────────────────────────────────────────

const RULES = {
  // Brute force: >10 failed logins from same IP in 5 min
  BRUTE_FORCE: {
    eventType: 'user.login.failed',
    window: 5 * 60 * 1000,
    threshold: 10,
    severity: 'HIGH',
    label: 'brute_force',
  },
  // Account takeover: successful login from new IP after recent failures
  ACCOUNT_TAKEOVER: {
    threshold: 3,
    window: 15 * 60 * 1000,
    severity: 'CRITICAL',
    label: 'account_takeover',
  },
  // Credential stuffing: >50 failed logins across multiple users from same IP in 10 min
  CREDENTIAL_STUFFING: {
    window: 10 * 60 * 1000,
    threshold: 50,
    severity: 'CRITICAL',
    label: 'credential_stuffing',
  },
  // Impossible travel: logins from geographically distant IPs in short timespan
  IMPOSSIBLE_TRAVEL: {
    window: 60 * 60 * 1000, // 1 hour
    severity: 'HIGH',
    label: 'impossible_travel',
  },
  // Abnormal login hour (for users with established patterns)
  ODD_HOUR: {
    severity: 'LOW',
    label: 'odd_hour_login',
  },
};

/**
 * Analyze a login event for anomalies.
 * Returns array of detected anomalies.
 */
async function analyzeLoginEvent(event) {
  const { payload, ipAddress, userId, createdAt } = event;
  const anomalies = [];
  const redis = getRedis();
  const now = Date.now();

  // ── Rule 1: Brute Force Detection ────────────────────────────────────────
  if (event.type === 'user.login.failed' && ipAddress) {
    const failKey = `sp:anomaly:fails:ip:${ipAddress}`;
    const pipeline = redis.multi();
    pipeline.incr(failKey);
    pipeline.expire(failKey, 300); // 5 min TTL
    const results = await pipeline.exec();
    const failCount = results[0][1];

    if (failCount >= RULES.BRUTE_FORCE.threshold) {

      const anomaly = {
        type: 'brute_force',
        severity: 'HIGH',
        confidence: Math.min(1, failCount / 20),
        details: {
          ip: ipAddress,
          failedAttempts: failCount,
          window: '5 minutes',
          recommendation: 'Consider blocking this IP temporarily.',
        },
      };

      anomalies.push(anomaly);

      await sendAlertEmail(anomaly);

      anomaliesDetected.inc({
        type: 'brute_force',
        severity: 'high'
      });
    }
  }

  // ── Rule 2: Account Takeover (success after many failures) ───────────────
  if (event.type === 'user.login.success' && userId && ipAddress) {
    const failKey = `sp:anomaly:fails:user:${userId}`;
    const recentFails = await redis.get(failKey);

    if (recentFails && parseInt(recentFails) >= RULES.ACCOUNT_TAKEOVER.threshold) {
      // Check if IP is different from usual
      const knownIpKey = `sp:anomaly:known-ip:${userId}`;
      const knownIp = await redis.get(knownIpKey);

      if (knownIp && knownIp !== ipAddress) {
        anomalies.push({
          type: 'account_takeover',
          severity: 'CRITICAL',
          confidence: 0.85,
          details: {
            userId,
            currentIp: ipAddress,
            knownIp,
            precedingFailures: parseInt(recentFails),
            recommendation: 'Require MFA verification immediately.',
          },
        });
        anomaliesDetected.inc({ type: 'account_takeover', severity: 'critical' });
      }
    }

    // Track this as the "known" IP for this user
    await redis.setex(`sp:anomaly:known-ip:${userId}`, 86400 * 7, ipAddress); // 7 day TTL

    // Reset fail counter on success
    await redis.del(`sp:anomaly:fails:user:${userId}`);
  }

  // Track per-user failures
  if (event.type === 'user.login.failed' && userId) {
    const userFailKey = `sp:anomaly:fails:user:${userId}`;
    const pipeline = redis.multi();
    pipeline.incr(userFailKey);
    pipeline.expire(userFailKey, 900); // 15 min TTL
    await pipeline.exec();
  }

  // ── Rule 3: Credential Stuffing ──────────────────────────────────────────
  if (event.type === 'user.login.failed' && ipAddress) {
    const stuffKey = `sp:anomaly:stuffing:${ipAddress}`;
    const pipeline = redis.multi();
    pipeline.pfadd(stuffKey, userId || 'anon'); // HyperLogLog for unique user count
    pipeline.expire(stuffKey, 600);
    pipeline.pfcount(stuffKey);
    const results = await pipeline.exec();
    const uniqueUsers = results[2][1];

    if (uniqueUsers >= 5) {
      const totalFails = await redis.get(`sp:anomaly:fails:ip:${ipAddress}`);
      if (parseInt(totalFails) >= RULES.CREDENTIAL_STUFFING.threshold) {
        anomalies.push({
          type: 'credential_stuffing',
          severity: 'CRITICAL',
          confidence: 0.9,
          details: {
            ip: ipAddress,
            uniqueUsersTargeted: uniqueUsers,
            totalAttempts: parseInt(totalFails),
            recommendation: 'Block IP, enable CAPTCHA, alert security team.',
          },
        });
        anomaliesDetected.inc({ type: 'credential_stuffing', severity: 'critical' });
      }
    }
  }

  // ── Rule 4: Off-Hours Login Detection ────────────────────────────────────
  if (event.type === 'user.login.success' && userId) {
    const hour = new Date(createdAt || now).getUTCHours();
    const isOddHour = hour >= 0 && hour <= 5; // 12am - 5am UTC

    if (isOddHour) {
      // Check if this user has ever logged in at odd hours before
      const oddHourKey = `sp:anomaly:odd-hour:${userId}`;
      const previousOddLogins = await redis.get(oddHourKey);

      if (!previousOddLogins) {
        anomalies.push({
          type: 'odd_hour_login',
          severity: 'LOW',
          confidence: 0.4,
          details: {
            userId,
            hour: `${hour}:00 UTC`,
            note: 'First login at unusual hour for this user.',
          },
        });
        anomaliesDetected.inc({ type: 'odd_hour_login', severity: 'low' });
      }

      await redis.setex(oddHourKey, 86400 * 30, '1');
    }
  }

  if (anomalies.length > 0) {
    logger.warn('Login anomalies detected', {
      eventType: event.type,
      userId,
      ipAddress,
      anomalyCount: anomalies.length,
      types: anomalies.map((a) => a.type),
    });
  }

  return anomalies;
}

/**
 * Get anomaly summary stats for dashboard
 */
async function getAnomalyStats(windowHours = 24) {
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

  const [totalEvents, failedLogins, criticalAnomalies] = await Promise.all([
    prisma.event.count({
      where: {
        type: { startsWith: 'user.login' },
        createdAt: { gte: since },
      },
    }),
    prisma.event.count({
      where: {
        type: 'user.login.failed',
        createdAt: { gte: since },
      },
    }),
    prisma.event.count({
      where: {
        type: { startsWith: 'user.login' },
        severity: 'CRITICAL',
        createdAt: { gte: since },
      },
    }),
  ]);

  return {
    window: `${windowHours}h`,
    totalLoginEvents: totalEvents,
    failedLogins,
    failRate: totalEvents > 0 ? ((failedLogins / totalEvents) * 100).toFixed(1) : 0,
    criticalAnomalies,
  };
}

module.exports = { analyzeLoginEvent, getAnomalyStats, RULES };
