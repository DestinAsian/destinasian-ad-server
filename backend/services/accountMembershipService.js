const Account = require('../models/Account');
const AccountMembership = require('../models/AccountMembership');
const User = require('../models/User');
const { runAtomicMutation } = require('./transactionService');
const { revokeAllUserSessions } = require('./authSessionService');
const { systemSessionAuthorized, sameId } = require('./accountAuthorizationService');
const { normalizeTotpToken, verifyTotpToken } = require('../utils/twoFactor');

function accessError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

const hasOwnerTwoFactor = (user) => user.twoFactorEnabled === true && Boolean(user.twoFactorSecret);
const unchangedSession = (user, version) => Number(user.tokenVersion || 0) === Number(version || 0);

async function invalidateMembershipSessions(userId, accountId, role, session) {
  const accountUpdate = role ? { $addToSet: { accounts: accountId } } : { $pull: { accounts: accountId } };
  const updated = await User.updateOne({ _id: userId }, {
    ...accountUpdate, $inc: { tokenVersion: 1 }
  }, { session });
  if (!updated.matchedCount && !role) return;
  if (!updated.matchedCount) {
    throw accessError(409, 'ACCOUNT_MEMBER_CHANGED', 'The user changed while saving. Retry the operation.');
  }
  await revokeAllUserSessions(userId, session);
}

async function createCanonicalAccount({ name, actor, auth }) {
  if (!name) throw accessError(400, 'ACCOUNT_NAME_REQUIRED', 'Account name is required.');
  if (!systemSessionAuthorized(actor, auth) || !auth.twoFactorVerified) {
    throw accessError(403, 'ACCOUNT_CREATE_FORBIDDEN', 'An administrator session verified with 2FA is required to create an account.');
  }
  return runAtomicMutation(async (session) => {
    const owner = await User.findById(actor._id).select('+twoFactorSecret').session(session);
    if (!owner || owner.isActive === false || !unchangedSession(owner, actor.tokenVersion)
      || !systemSessionAuthorized(owner, auth) || !hasOwnerTwoFactor(owner) || !auth.twoFactorVerified) {
      throw accessError(403, 'ACCOUNT_CREATE_FORBIDDEN', 'An administrator session verified with 2FA is required to create an account.');
    }

    const [account] = await Account.create([{
      name, owner: owner._id, email: owner.email, membershipMode: 'canonical'
    }], { session });
    await AccountMembership.create([{
      accountId: account._id, userId: owner._id, role: 'owner', status: 'active', grantedBy: owner._id
    }], { session });
    await invalidateMembershipSessions(owner._id, account._id, 'owner', session);
    return account;
  }, { requireTransaction: true });
}

async function verifyAccountOwnerStepUp({ accountId, actor, auth, code, session }) {
  if (auth.source !== 'cookie' || !auth.twoFactorVerified || !sameId(actor.accountId, accountId)) {
    throw accessError(403, 'ACCOUNT_OWNER_SESSION_REQUIRED', 'Select this account and sign in as an Owner with 2FA.');
  }

  const currentActor = await User.findById(actor._id).select('+twoFactorSecret').session(session);
  const member = await AccountMembership.exists({ accountId, userId: actor._id, role: 'owner', status: 'active' })
    .session(session);
  if (!currentActor || currentActor.isActive === false || !unchangedSession(currentActor, actor.tokenVersion)
    || !hasOwnerTwoFactor(currentActor) || !member) {
    throw accessError(403, 'ACCOUNT_OWNER_REQUIRED', 'Only an active Owner can perform this account action.');
  }

  const token = normalizeTotpToken(code);
  if (!token) throw accessError(403, 'OWNER_2FA_REQUIRED', 'Enter a valid 6-digit authenticator code.');
  if (!verifyTotpToken({ secret: currentActor.twoFactorSecret, token })) {
    throw accessError(403, 'OWNER_2FA_INVALID', 'Invalid two-factor code.');
  }
}

async function requireRemainingOwner(accountId, targetId, session) {
  const owners = await AccountMembership.find({
    accountId, status: 'active', role: 'owner', userId: { $ne: targetId }
  }).select('userId').session(session).lean();
  const remaining = await User.exists({
    _id: { $in: owners.map(({ userId }) => userId) },
    isActive: { $ne: false },
    twoFactorEnabled: true,
    twoFactorSecret: { $type: 'string', $ne: '' }
  }).session(session);
  if (!remaining) {
    throw accessError(409, 'LAST_ACTIVE_OWNER', 'This account must keep at least one active Owner with 2FA.');
  }
}

async function changeAccountMembership({ accountId, targetId, targetEmail, actor, auth, code, role, expectedRole }) {
  if (![null, 'owner', 'editor'].includes(role)) {
    throw accessError(400, 'ACCOUNT_ROLE_INVALID', 'Choose Owner or Editor.');
  }

  return runAtomicMutation(async (session) => {
    // Serialize changes to the Owner set before checking who can grant or revoke access.
    const account = await Account.findOneAndUpdate({
      _id: accountId, isActive: true, membershipMode: 'canonical'
    }, { $inc: { membershipRevision: 1 } }, { session }).select('owner');
    if (!account) throw accessError(404, 'ACCOUNT_MEMBERSHIP_UNAVAILABLE', 'Account membership is unavailable.');

    await verifyAccountOwnerStepUp({ accountId, actor, auth, code, session });
    // Resolve an exact email only after the caller passes account authorization and step-up.
    let target;
    if (targetEmail) {
      target = await User.findOne({ email: targetEmail }).select('+twoFactorSecret').session(session);
      if (!target || target.isActive === false) {
        throw accessError(409, 'ACCOUNT_MEMBER_INACTIVE', 'The user must exist and be active.');
      }
      targetId = target._id;
    }

    const membership = await AccountMembership.findOne({ accountId, userId: targetId }).session(session);
    if (expectedRole && (membership?.status !== 'active' || membership.role !== expectedRole)) {
      throw accessError(409, 'ACCOUNT_MEMBER_ROLE_CHANGED', 'This user is no longer an active Owner. Reload the owner list.');
    }
    if (!role && (!membership || membership.status === 'revoked')) return false;

    if (membership?.status === 'active' && membership.role === 'owner' && role !== 'owner') {
      await requireRemainingOwner(accountId, targetId, session);
    }
    if (role !== 'owner' && sameId(account.owner, targetId)) {
      throw accessError(409, 'PRIMARY_OWNER_REQUIRED', 'The primary Owner must be transferred before removing their access.');
    }
    if (role) {
      target ||= await User.findById(targetId).select('+twoFactorSecret').session(session);
      if (!target || target.isActive === false) {
        throw accessError(409, 'ACCOUNT_MEMBER_INACTIVE', 'The user must exist and be active.');
      }
      if (role === 'owner' && !hasOwnerTwoFactor(target)) {
        throw accessError(409, 'OWNER_2FA_SETUP_REQUIRED', 'The new Owner must enable 2FA before being granted Owner access.');
      }
      if (membership?.status === 'active' && membership.role === role) return false;
      await AccountMembership.updateOne({ accountId, userId: targetId }, {
        $set: { role, status: 'active', grantedBy: actor._id },
        $unset: { revokedAt: 1 }
      }, { session, upsert: true, runValidators: true });
    } else {
      membership.status = 'revoked';
      membership.revokedAt = new Date();
      await membership.save({ session });
    }

    await invalidateMembershipSessions(targetId, accountId, role, session);
    return targetId;
  }, { requireTransaction: true });
}

module.exports = {
  createCanonicalAccount, changeAccountMembership, invalidateMembershipSessions, verifyAccountOwnerStepUp, accessError
};
