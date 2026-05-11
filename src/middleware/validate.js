// src/middleware/validate.js
const Joi = require('joi');

// ─── Schemas ─────────────────────────────────────────────────────────────────

const eventSchema = Joi.object({
  type: Joi.string()
    .pattern(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/)
    .max(100)
    .required()
    .example('user.login')
    .description('Dot-separated event type, e.g. user.login, payment.failed'),

  source: Joi.string().alphanum().max(64).required()
    .description('Service or component emitting this event'),

  severity: Joi.string()
    .valid('DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL')
    .default('INFO'),

  userId: Joi.string().max(128).optional().allow(null),
  sessionId: Joi.string().max(128).optional().allow(null),

  payload: Joi.object().required()
    .description('Arbitrary event data'),

  metadata: Joi.object().optional(),
  duration: Joi.number().integer().min(0).max(300000).optional()
    .description('Duration in milliseconds'),
  statusCode: Joi.number().integer().min(100).max(599).optional(),
});

const batchEventsSchema = Joi.object({
  events: Joi.array()
    .items(eventSchema)
    .min(1)
    .max(500)
    .required(),
});

const createApiKeySchema = Joi.object({
  name: Joi.string().min(1).max(100).required(),
  scopes: Joi.array()
    .items(
      Joi.string().valid(
        'events:write', 'events:read',
        'analytics:read', 'alerts:manage',
        'keys:manage', '*'
      )
    )
    .min(1)
    .required(),
  rateLimit: Joi.number().integer().min(100).max(1000000).default(1000),
});

const createAlertSchema = Joi.object({
  name: Joi.string().min(1).max(100).required(),
  description: Joi.string().max(500).optional(),
  condition: Joi.object({
    metric: Joi.string().required(),       // e.g. "event_rate", "error_rate"
    operator: Joi.string().valid('>', '<', '>=', '<=', '==').required(),
    threshold: Joi.number().required(),
    window: Joi.number().integer().min(60).max(86400).required(), // seconds
    filters: Joi.object().optional(),
  }).required(),
  channels: Joi.array()
    .items(
      Joi.object({
        type: Joi.string().valid('webhook', 'email').required(),
        url: Joi.when('type', {
          is: 'webhook',
          then: Joi.string().uri().required(),
        }),
        address: Joi.when('type', {
          is: 'email',
          then: Joi.string().email().required(),
        }),
      })
    )
    .min(1)
    .required(),
  cooldownMins: Joi.number().integer().min(1).max(1440).default(5),
});

const queryParamsSchema = Joi.object({
  from: Joi.date().iso().optional(),
  to: Joi.date().iso().optional(),
  type: Joi.string().optional(),
  source: Joi.string().optional(),
  severity: Joi.string().valid('DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL').optional(),
  userId: Joi.string().optional(),
  limit: Joi.number().integer().min(1).max(1000).default(100),
  offset: Joi.number().integer().min(0).default(0),
  granularity: Joi.string().valid('minute', 'hour', 'day').default('hour'),
});

// ─── Middleware factory ───────────────────────────────────────────────────────

function validate(schema, target = 'body') {
  return (req, res, next) => {
    const data = target === 'query' ? req.query : req.body;
    const { error, value } = schema.validate(data, {
      abortEarly: false,
      stripUnknown: true,
      convert: true,
    });

    if (error) {
      return res.status(400).json({
        error: 'Validation Error',
        details: error.details.map((d) => ({
          field: d.path.join('.'),
          message: d.message,
        })),
      });
    }

    // Replace with validated/coerced values
    if (target === 'query') {
      req.validatedQuery = value;
    } else {
      req.body = value;
    }

    next();
  };
}

module.exports = {
  validate,
  schemas: {
    event: eventSchema,
    batchEvents: batchEventsSchema,
    createApiKey: createApiKeySchema,
    createAlert: createAlertSchema,
    queryParams: queryParamsSchema,
  },
};
