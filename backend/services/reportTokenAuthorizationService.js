const ReportToken = require('../models/ReportToken');
const User = require('../models/User');

const activeLegacyIssuer = (userId) => ({
  _id: userId, role: { $in: ['owner', 'admin'] }, isActive: { $ne: false }, twoFactorEnabled: true
});

async function preserveAccountReportTokens({ accountId, previousOwnerId, nextOwnerId, session }) {
  const now = new Date();
  const liveLegacyTokens = {
    account: accountId, kind: { $ne: 'account' }, revokedAt: null, expiresAt: { $gt: now }
  };

  if (await User.exists(activeLegacyIssuer(previousOwnerId)).session(session)) {
    await ReportToken.updateMany({ ...liveLegacyTokens, owner: previousOwnerId }, {
      $set: { kind: 'account', approvedBy: previousOwnerId, approvedAt: now }
    }, { session });
  }

  // These tokens are currently unauthorized and must stay invalid when their issuer becomes Owner.
  await ReportToken.updateMany({ ...liveLegacyTokens, owner: nextOwnerId }, {
    $set: { revokedAt: now }
  }, { session });
}

module.exports = { activeLegacyIssuer, preserveAccountReportTokens };
