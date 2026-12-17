const crypto = require('crypto');
const AuthRateLimit = require('../models/AuthRateLimit');

const hashKey = (scope, identifier) => crypto
  .createHash('sha256')
  .update(`${scope}:${identifier}`)
  .digest('hex');

const normalizeIdentifiers = (identifiers) => Array.from(new Set(
  (identifiers || [])
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean)
));

const consumeKey = async ({ scope, identifier, limit, windowMs }) => {
  const key = hashKey(scope, identifier);
  const now = new Date();
  const nextExpiry = new Date(now.getTime() + windowMs);
  const activeWindowExpression = {
    $gt: [
      { $ifNull: ['$expiresAt', new Date(0)] },
      now
    ]
  };

  const count = { $ifNull: ['$count', 0] };
  const update = [
    {
      $set: {
        scope,
        count: {
          $cond: [
            activeWindowExpression,
            { $cond: [{ $lt: [count, limit] }, { $add: [count, 1] }, count] },
            1
          ]
        },
        windowStartedAt: {
          $cond: [activeWindowExpression, '$windowStartedAt', now]
        },
        expiresAt: {
          $cond: [activeWindowExpression, '$expiresAt', nextExpiry]
        }
      }
    }
  ];

  const reserve = () => AuthRateLimit.findOneAndUpdate({ key }, update, { upsert: true, new: false });
  let previous;
  try {
    previous = await reserve();
  } catch (error) {
    if (error?.code !== 11000) throw error;
    previous = await reserve();
  }

  // The pre-update state determines whether this request got a slot, even under concurrency.
  const sameWindow = previous?.expiresAt > now;
  const expiresAt = sameWindow ? previous.expiresAt : nextExpiry;
  const retryAfterMs = expiresAt.getTime() - Date.now();
  return {
    key,
    expiresAt,
    blocked: Boolean(sameWindow && previous.count >= limit),
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000))
  };
};

const consumeAuthRateLimit = async ({ scope, identifiers, limit, windowMs }) => {
  const reservations = [];
  for (const identifier of normalizeIdentifiers(identifiers)) {
    const result = await consumeKey({ scope, identifier, limit, windowMs });
    // Once the IP is blocked, leave any supplied account identifier untouched.
    if (result.blocked) return { blocked: true, retryAfterSeconds: result.retryAfterSeconds };
    reservations.push({ key: result.key, expiresAt: result.expiresAt });
  }
  return { blocked: false, reservations };
};

const releaseAuthRateLimit = async (reservations) => {
  // Return only this successful request's slot, and only within its original window.
  await AuthRateLimit.bulkWrite(reservations.map(({ key, expiresAt }) => ({
    updateOne: { filter: { key, expiresAt, count: { $gt: 0 } }, update: { $inc: { count: -1 } } }
  })));
};

const clearAuthRateLimit = async ({ scope, identifiers }) => {
  const keys = normalizeIdentifiers(identifiers).map((identifier) => hashKey(scope, identifier));
  if (keys.length === 0) return;
  await AuthRateLimit.deleteMany({ key: { $in: keys } });
};

const getRequestIp = (req) => String(
  req.ip
  || req.socket?.remoteAddress
  || 'unknown'
).trim();

module.exports = {
  consumeAuthRateLimit,
  clearAuthRateLimit,
  releaseAuthRateLimit,
  getRequestIp
};
