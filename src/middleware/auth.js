// src/middleware/auth.js
const crypto = require('crypto');
const { prisma } = require('../utils/db');
const { cacheGet, cacheSet } = require('../utils/redis');
const logger = require('../utils/logger');

const KEY_CACHE_TTL = 300; // 5 minutes

/**
 * Hash a raw API key using SHA-256
 */
function hashApiKey(rawKey) {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

/**
 * Generate a new API key: prefix_base64random
 * Returns { rawKey, keyHash, prefix }
 */
function generateApiKey() {
  const raw = crypto.randomBytes(32).toString('base64url');
  const prefix = raw.substring(0, 8);
  const rawKey = `sp_${prefix}_${raw}`;
  const keyHash = hashApiKey(rawKey);
  return { rawKey, keyHash, prefix };
}

/**
 * Lookup and validate an API key.
 * Checks Redis cache first, falls back to DB.
 */
async function resolveApiKey(rawKey) {
  const keyHash = hashApiKey(rawKey);
  const cacheKey = `apikey:${keyHash}`;

  // 1. Try Redis cache
  const cached = await cacheGet(cacheKey).catch(() => null);
  if (cached) return cached;

  // 2. Hit DB
  const apiKey = await prisma.apiKey.findUnique({
    where: { keyHash },
    select: {
      id: true,
      name: true,
      prefix: true,
      scopes: true,
      rateLimit: true,
      isActive: true,
    },
  });

  if (!apiKey || !apiKey.isActive) return null;

  // 3. Update lastUsedAt async (fire and forget)
  prisma.apiKey.update({
    where: { id: apiKey.id },
    data: { lastUsedAt: new Date() },
  }).catch(() => {});

  // 4. Cache it
  await cacheSet(cacheKey, apiKey, KEY_CACHE_TTL).catch(() => {});

  return apiKey;
}

/**
 * Authentication middleware.
 * Expects: Authorization: Bearer sp_xxx_...
 */
async function authenticate(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: 'Unauthorized',
      message: 'Missing or invalid Authorization header. Use: Bearer <api_key>',
    });
  }

  const rawKey = authHeader.slice(7).trim();

  try {
    const apiKey = await resolveApiKey(rawKey);
    if (!apiKey) {
      logger.warn('Invalid API key attempt', {
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      return res.status(401).json({ error: 'Unauthorized', message: 'Invalid API key' });
    }

    // Attach to request for downstream use
    req.apiKey = apiKey;
    next();
  } catch (err) {
    logger.error('Auth middleware error', { error: err.message });
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}

/**
 * Scope-based authorization factory.
 * Usage: requireScope('events:write')
 */
function requireScope(scope) {
  return (req, res, next) => {
    if (!req.apiKey) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!req.apiKey.scopes.includes(scope) && !req.apiKey.scopes.includes('*')) {
      return res.status(403).json({
        error: 'Forbidden',
        message: `This key lacks the required scope: ${scope}`,
      });
    }
    next();
  };
}

module.exports = { authenticate, requireScope, generateApiKey, hashApiKey };
