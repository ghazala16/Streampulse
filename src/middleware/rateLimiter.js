// src/middleware/rateLimiter.js
const { checkRateLimit } = require('../utils/redis');
const { rateLimitHits } = require('../utils/metrics');
const logger = require('../utils/logger');

/**
 * Per-API-key sliding window rate limiter.
 * Reads limit from the apiKey.rateLimit field (requests/hour).
 */
async function rateLimiter(req, res, next) {
  // Skip if no API key attached (let auth middleware handle it)
  if (!req.apiKey) return next();

  const { id, prefix, rateLimit } = req.apiKey;
  const windowMs = 60 * 60 * 1000; // 1 hour
  const redisKey = `sp:ratelimit:${id}`;

  try {
    const result = await checkRateLimit(redisKey, rateLimit, windowMs);

    // Always send rate limit headers
    res.setHeader('X-RateLimit-Limit', rateLimit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', Math.floor(result.resetAt.getTime() / 1000));
    res.setHeader('X-RateLimit-Policy', `${rateLimit};w=3600`);

    if (!result.allowed) {
      rateLimitHits.inc({ key_prefix: prefix, route: req.path });
      logger.warn('Rate limit exceeded', {
        keyPrefix: prefix,
        count: result.count,
        limit: rateLimit,
        ip: req.ip,
      });

      return res.status(429).json({
        error: 'Too Many Requests',
        message: `Rate limit exceeded. ${rateLimit} requests/hour allowed.`,
        retryAfter: Math.ceil((result.resetAt.getTime() - Date.now()) / 1000),
      });
    }

    next();
  } catch (err) {
    // Fail open — if Redis is down, don't block legitimate traffic
    logger.error('Rate limiter Redis error, failing open', { error: err.message });
    next();
  }
}

/**
 * Global IP-based rate limiter for public endpoints (pre-auth).
 * Stricter: 60 req/min.
 */
async function globalRateLimiter(req, res, next) {
  const ip = req.ip;
  const limit = 60;
  const windowMs = 60 * 1000; // 1 minute
  const redisKey = `sp:global-rl:${ip}`;

  try {
    const result = await checkRateLimit(redisKey, limit, windowMs);

    if (!result.allowed) {
      return res.status(429).json({
        error: 'Too Many Requests',
        message: 'Too many requests from this IP. Please slow down.',
      });
    }
    next();
  } catch {
    next(); // Fail open
  }
}

module.exports = { rateLimiter, globalRateLimiter };
