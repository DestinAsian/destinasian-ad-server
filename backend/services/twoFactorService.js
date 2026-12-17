const User = require('../models/User');
const { getTotpStep, normalizeTotpToken } = require('../utils/twoFactor');

async function consumeTwoFactorToken({ user, token, session, allowClockSkew }) {
  const step = getTotpStep({ secret: user.twoFactorSecret, token, allowClockSkew });
  if (step === null) return 'invalid';

  // Match the current enrollment and consume the step once across sessions and actions.
  const result = await User.updateOne({
    _id: user._id,
    isActive: { $ne: false },
    twoFactorEnabled: true,
    twoFactorSecret: user.twoFactorSecret,
    tokenVersion: user.tokenVersion || { $in: [0, null] },
    $or: [{ twoFactorLastUsedStep: null }, { twoFactorLastUsedStep: { $lt: step } }]
  }, {
    $set: { twoFactorLastUsedStep: step, twoFactorLastVerifiedAt: new Date() }
  }, { session });

  return result.matchedCount ? 'verified' : 'used';
}

const stepUpError = (code, message) => Object.assign(new Error(message), { statusCode: 403, code });

async function verifySensitiveTwoFactor({ user, token, session }) {
  const normalized = normalizeTotpToken(token);
  if (!normalized) throw stepUpError('OWNER_2FA_REQUIRED', 'Enter a valid 6-digit authenticator code.');
  if (!user || user.twoFactorEnabled !== true || !user.twoFactorSecret) {
    throw stepUpError('OWNER_2FA_SETUP_REQUIRED', 'Enable two-factor authentication before performing this action.');
  }

  const result = await consumeTwoFactorToken({ user, token: normalized, session });
  if (result === 'invalid') throw stepUpError('OWNER_2FA_INVALID', 'The authenticator code is incorrect or expired.');
  if (result === 'used') throw stepUpError('OWNER_2FA_REUSED', 'This code is no longer usable. Wait for a new authenticator code and try again.');
}

async function verifyActorTwoFactor({ actor, token, session }) {
  const current = await User.findById(actor._id).select('+twoFactorSecret').session(session);
  if (!current || current.isActive === false || Number(current.tokenVersion || 0) !== Number(actor.tokenVersion || 0)) {
    throw Object.assign(new Error('Session expired. Please sign in again.'), { statusCode: 401 });
  }
  await verifySensitiveTwoFactor({ user: current, token, session });
}

module.exports = { consumeTwoFactorToken, verifySensitiveTwoFactor, verifyActorTwoFactor };
