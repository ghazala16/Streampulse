// src/utils/redis.js
const Redis = require('ioredis');
const logger = require('./logger');
const { redisConnected, redisOperationDuration } = require('./metrics');

let client = null;

function createRedisClient() {
  const redis = new Redis({
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    db: parseInt(process.env.REDIS_DB) || 0,
    maxRetriesPerRequest: 3,
    retryStrategy: (times) => {
      if (times > 10) return null; // Stop retrying after 10 attempts
      return Math.min(times * 100, 3000);
    },
    lazyConnect: false,
  });

  redis.on('connect', () => {
    logger.info('Redis connected');
    redisConnected.set(1);
  });

  redis.on('error', (err) => {
    logger.error('Redis error', { error: err.message });
    redisConnected.set(0);
  });

  redis.on('close', () => {
    logger.warn('Redis connection closed');
    redisConnected.set(0);
  });

  return redis;
}

function getRedis() {
  if (!client) {
    client = createRedisClient();
  }
  return client;
}

// Instrumented wrapper for redis operations
async function redisOp(operation, fn) {
  const end = redisOperationDuration.startTimer({ operation });
  try {
    const result = await fn(getRedis());
    end({ status: 'success' });
    return result;
  } catch (err) {
    end({ status: 'error' });
    throw err;
  }
}

// ─── High-level helpers ───────────────────────────────────────────────────────

/**
 * Sliding window rate limit check using Redis sorted sets.
 * Returns { allowed: bool, remaining: int, resetAt: Date }
 */
async function checkRateLimit(key, limit, windowMs) {
  const redis = getRedis();
  const now = Date.now();
  const windowStart = now - windowMs;
  const multi = redis.multi();

  multi.zremrangebyscore(key, '-inf', windowStart);
  multi.zadd(key, now, `${now}-${Math.random()}`);
  multi.zcard(key);
  multi.pexpire(key, windowMs);

  const results = await multi.exec();
  const count = results[2][1];
  const allowed = count <= limit;
  const remaining = Math.max(0, limit - count);
  const resetAt = new Date(now + windowMs);

  return { allowed, remaining, resetAt, count };
}

/**
 * Cache a value in Redis with TTL
 */
async function cacheSet(key, value, ttlSeconds) {
  return redisOp('set', (r) =>
    r.setex(`sp:cache:${key}`, ttlSeconds, JSON.stringify(value))
  );
}

/**
 * Get a cached value from Redis
 */
async function cacheGet(key) {
  const raw = await redisOp('get', (r) => r.get(`sp:cache:${key}`));
  return raw ? JSON.parse(raw) : null;
}

/**
 * Delete a cache key
 */
async function cacheDel(key) {
  return redisOp('del', (r) => r.del(`sp:cache:${key}`));
}

/**
 * Increment a counter with expiry (for rolling windows)
 */
async function incrWithExpiry(key, ttlSeconds) {
  const redis = getRedis();
  const multi = redis.multi();
  multi.incr(key);
  multi.expire(key, ttlSeconds);
  const results = await multi.exec();
  return results[0][1];
}

/**
 * Publish a message to a Redis channel (pub/sub for real-time alerts)
 */
async function publish(channel, message) {
  return redisOp('publish', (r) =>
    r.publish(`sp:${channel}`, JSON.stringify(message))
  );
}

/**
 * Track event counts in a time-series window using Redis sorted sets
 */
async function trackEventWindow(eventType, source, ttlSeconds = 3600) {
  const redis = getRedis();
  const now = Date.now();
  const key = `sp:events:${eventType}:${source}`;
  const multi = redis.multi();
  multi.zadd(key, now, now.toString());
  multi.expire(key, ttlSeconds);
  return multi.exec();
}

/**
 * Count events in a time window from Redis
 */
async function countEventWindow(eventType, source, windowMs) {
  const redis = getRedis();
  const now = Date.now();
  return redis.zcount(`sp:events:${eventType}:${source}`, now - windowMs, now);
}

module.exports = {
  getRedis,
  redisOp,
  checkRateLimit,
  cacheSet,
  cacheGet,
  cacheDel,
  incrWithExpiry,
  publish,
  trackEventWindow,
  countEventWindow,
};
