// src/routes/keys.js
const express = require('express');
const router = express.Router();
const { prisma } = require('../utils/db');
const { validate, schemas } = require('../middleware/validate');
const { requireScope } = require('../middleware/auth');
const { generateApiKey, hashApiKey } = require('../middleware/auth');
const { cacheDel } = require('../utils/redis');
const logger = require('../utils/logger');

/**
 * POST /api/keys
 * Create a new API key
 */
router.post(
  '/',
  requireScope('keys:manage'),
  validate(schemas.createApiKey),
  async (req, res) => {
    const { name, scopes, rateLimit } = req.body;
    const { rawKey, keyHash, prefix } = generateApiKey();

    const apiKey = await prisma.apiKey.create({
      data: { name, keyHash, prefix, scopes, rateLimit },
      select: { id: true, name: true, prefix: true, scopes: true, rateLimit: true, createdAt: true },
    });

    logger.info('API key created', { keyId: apiKey.id, name, scopes });

    // Return rawKey ONLY on creation — never stored in plaintext
    return res.status(201).json({
      ...apiKey,
      key: rawKey,
      warning: 'Store this key securely. It will not be shown again.',
    });
  }
);

/**
 * GET /api/keys
 * List all keys (no secret values)
 */
router.get('/', requireScope('keys:manage'), async (req, res) => {
  const keys = await prisma.apiKey.findMany({
    select: {
      id: true, name: true, prefix: true, scopes: true,
      rateLimit: true, isActive: true, lastUsedAt: true, createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
  });
  return res.json({ data: keys, total: keys.length });
});

/**
 * DELETE /api/keys/:id
 * Revoke an API key
 */
router.delete('/:id', requireScope('keys:manage'), async (req, res) => {
  const key = await prisma.apiKey.findUnique({ where: { id: req.params.id } });
  if (!key) return res.status(404).json({ error: 'Key not found' });

  await prisma.apiKey.update({
    where: { id: req.params.id },
    data: { isActive: false },
  });

  // Invalidate cache immediately
  await cacheDel(`apikey:${key.keyHash}`).catch(() => {});

  logger.warn('API key revoked', { keyId: req.params.id, name: key.name });

  return res.json({ message: 'Key revoked successfully' });
});

module.exports = router;
