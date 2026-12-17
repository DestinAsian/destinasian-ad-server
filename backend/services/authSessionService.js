const crypto = require('crypto');
const { isObjectIdOrHexString } = require('mongoose');
const AuthSession = require('../models/AuthSession');
const { REFRESH_TOKEN_MAX_AGE_MS } = require('../config/authCookies');
const { getRequestIp } = require('./authRateLimitService');

const hashValue = (value) => crypto.createHash('sha256').update(String(value || '')).digest('hex');
const generateRefreshToken = () => crypto.randomBytes(48).toString('hex');

const buildRequestMetadata = (req) => ({
  ipHash: hashValue(getRequestIp(req)),
  userAgentHash: hashValue(req.get?.('user-agent') || '')
});

const activeSessionFilter = () => ({
  revokedAt: { $exists: false },
  expiresAt: { $gt: new Date() }
});

const validSessionIdentity = ({ sessionId, userId }) =>
  isObjectIdOrHexString(sessionId) && isObjectIdOrHexString(userId);

const sessionIdentityFilter = ({ sessionId, userId }) => ({ _id: sessionId, user: userId });

const getAccessSession = ({ sessionId, userId, tokenVersion }) => {
  if (!validSessionIdentity({ sessionId, userId })) return null;
  return AuthSession.findOne({
    ...sessionIdentityFilter({ sessionId, userId }),
    tokenVersion,
    ...activeSessionFilter()
  }).select('twoFactorVerified').lean();
};

const updateAuthSessionAccount = async ({ sessionId, userId, tokenVersion, accountId }) => {
  const result = await AuthSession.updateOne({
    ...sessionIdentityFilter({ sessionId, userId }),
    tokenVersion,
    ...activeSessionFilter()
  }, { $set: { account: accountId } });
  return result.matchedCount === 1;
};

const createAuthSession = async ({ userId, accountId, tokenVersion, twoFactorVerified = false, req }) => {
  const refreshToken = generateRefreshToken();
  const session = await AuthSession.create({
    tokenHash: hashValue(refreshToken),
    user: userId,
    account: accountId,
    tokenVersion: Number(tokenVersion || 0),
    twoFactorVerified,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_MAX_AGE_MS),
    lastUsedAt: new Date(),
    ...buildRequestMetadata(req)
  });
  return { session, refreshToken };
};

const rotateAuthSession = async ({ refreshToken, accountId, req }) => {
  const currentTokenHash = hashValue(refreshToken);
  const nextRefreshToken = generateRefreshToken();
  const session = await AuthSession.findOneAndUpdate(
    {
      tokenHash: currentTokenHash,
      account: accountId,
      ...activeSessionFilter()
    },
    {
      $set: {
        tokenHash: hashValue(nextRefreshToken),
        previousTokenHash: currentTokenHash,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_MAX_AGE_MS),
        lastUsedAt: new Date(),
        ...buildRequestMetadata(req)
      }
    },
    { new: true }
  );

  return session ? { session, refreshToken: nextRefreshToken } : null;
};

const getAuthSession = (refreshToken) => AuthSession.findOne({
  tokenHash: hashValue(refreshToken),
  ...activeSessionFilter()
});

// A spent token can identify a refresh conflict without authenticating the request.
const wasRefreshTokenRotated = (refreshToken) => AuthSession.exists({
  previousTokenHash: hashValue(refreshToken),
  ...activeSessionFilter()
});

const replaceAuthSession = async ({ currentRefreshToken, userId, accountId, tokenVersion, twoFactorVerified = false, req }) => {
  if (currentRefreshToken) {
    await AuthSession.updateOne(
      { tokenHash: hashValue(currentRefreshToken), revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } }
    );
  }
  return createAuthSession({ userId, accountId, tokenVersion, twoFactorVerified, req });
};

const revokeAuthSession = async (refreshToken) => {
  if (!refreshToken) return;
  await AuthSession.updateOne(
    { tokenHash: hashValue(refreshToken), revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } }
  );
};

const revokeLogoutSessions = async ({ refreshToken, sessionId, userId }) => {
  const credentials = [];
  if (validSessionIdentity({ sessionId, userId })) {
    credentials.push(sessionIdentityFilter({ sessionId, userId }));
  }
  if (refreshToken) {
    const tokenHash = hashValue(refreshToken);
    // A refresh already in flight can rotate the cookie before logout reaches MongoDB.
    // The previous hash is accepted only for revocation.
    credentials.push({ tokenHash }, { previousTokenHash: tokenHash });
  }
  if (credentials.length === 0) return [];

  const sessions = await AuthSession.find({ $or: credentials }).select('_id').lean();
  const sessionIds = sessions.map(({ _id }) => _id);
  if (sessionIds.length > 0) {
    // Revoke by stable ID so an overlapping refresh cannot move the matched session.
    await AuthSession.updateMany(
      { _id: { $in: sessionIds }, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date() } }
    );
  }
  return sessionIds;
};

const revokeAllUserSessions = async (userIds, session) => {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  await AuthSession.updateMany(
    { user: { $in: ids }, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date() } },
    { session }
  );
};

module.exports = {
  createAuthSession,
  rotateAuthSession,
  getAuthSession,
  wasRefreshTokenRotated,
  getAccessSession,
  updateAuthSessionAccount,
  replaceAuthSession,
  revokeAuthSession,
  revokeLogoutSessions,
  revokeAllUserSessions
};
