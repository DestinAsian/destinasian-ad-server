const Account = require('../models/Account');
const AccountMembership = require('../models/AccountMembership');
const User = require('../models/User');
const { applySession, runAtomicMutation } = require('./transactionService');
const { revokeAllUserSessions } = require('./authSessionService');
const { preserveAccountReportTokens } = require('./reportTokenAuthorizationService');
const {
  systemSessionAuthorized, sameId, getCanonicalAccountRole, canManageAccount
} = require('./accountAuthorizationService');
const { verifySensitiveTwoFactor } = require('./twoFactorService');

function accessError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

const hasTwoFactor = (user) => user.twoFactorEnabled === true && Boolean(user.twoFactorSecret);
const unchangedSession = (user, version) => Number(user.tokenVersion || 0) === Number(version || 0);

async function lockCanonicalAccount(accountId, session) {
  // Serialize membership and reporting token mutations on the account.
  const account = await Account.findOneAndUpdate({
    _id: accountId, isActive: true, membershipMode: 'canonical'
  }, { $inc: { membershipRevision: 1 } }, { session }).select('owner');
  if (!account) throw accessError(404, 'ACCOUNT_MEMBERSHIP_UNAVAILABLE', 'Account membership is unavailable.');
  return account;
}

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

async function invalidateLegacyAccountSessions(account, session) {
  const memberIds = [...new Set([
    account.owner, ...account.sharedUsers.map(({ user }) => user)
  ].filter(Boolean).map(String))];
  await User.updateMany({ _id: { $in: memberIds } }, { $inc: { tokenVersion: 1 } }, { session });
  await revokeAllUserSessions(memberIds, session);
}

async function createCanonicalAccount({ name, actor, auth }) {
  if (!name) throw accessError(400, 'ACCOUNT_NAME_REQUIRED', 'Account name is required.');
  if (!systemSessionAuthorized(actor, auth) || !auth.twoFactorVerified) {
    throw accessError(403, 'ACCOUNT_CREATE_FORBIDDEN', 'An administrator session verified with 2FA is required to create an account.');
  }
  return runAtomicMutation(async (session) => {
    const owner = await User.findById(actor._id).select('+twoFactorSecret').session(session);
    if (!owner || owner.isActive === false || !unchangedSession(owner, actor.tokenVersion)
      || !systemSessionAuthorized(owner, auth) || !hasTwoFactor(owner) || !auth.twoFactorVerified) {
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

async function verifyAccountManagementStepUp({ account, actor, auth, code, session, primaryOnly = false }) {
  if (auth.source !== 'cookie' || !auth.twoFactorVerified || !sameId(actor.accountId, account._id)) {
    throw accessError(403, 'ACCOUNT_OWNER_SESSION_REQUIRED', 'Select this account and sign in with 2FA.');
  }

  const currentActor = await User.findById(actor._id).select('+twoFactorSecret').session(session);
  const member = await AccountMembership.findOne({ accountId: account._id, userId: actor._id, status: 'active' })
    .select('role').session(session).lean();
  const role = getCanonicalAccountRole(account, actor._id, member?.role);
  if (!currentActor || currentActor.isActive === false || !unchangedSession(currentActor, actor.tokenVersion)
    || !hasTwoFactor(currentActor) || !canManageAccount(role)) {
    throw accessError(403, 'ACCOUNT_OWNER_REQUIRED', 'Only an active Owner or Administrator can perform this action.');
  }
  if (primaryOnly && role !== 'owner') {
    throw accessError(403, 'PRIMARY_OWNER_REQUIRED', 'Only the Owner can change account access.');
  }

  await verifySensitiveTwoFactor({ user: currentActor, token: code, session });
}

async function changeAccountMembership({ accountId, targetId, targetEmail, actor, auth, code, role, grantOnly, expectedRole }) {
  if (![null, 'administrator', 'editor'].includes(role)) {
    throw accessError(400, 'ACCOUNT_ROLE_INVALID', 'Choose Administrator or Editor.');
  }

  return runAtomicMutation(async (session) => {
    const account = await lockCanonicalAccount(accountId, session);
    await verifyAccountManagementStepUp({ account, actor, auth, code, session, primaryOnly: true });
    // Resolve an exact email only after the caller passes account authorization and step-up.
    let target;
    if (targetEmail) {
      target = await User.findOne({ email: targetEmail }).select('+twoFactorSecret').session(session);
      if (!target || target.isActive === false) {
        throw accessError(409, 'ACCOUNT_MEMBER_INACTIVE', 'The user must exist and be active.');
      }
      targetId = target._id;
    }

    if (sameId(account.owner, targetId)) {
      throw accessError(409, 'PRIMARY_OWNER_REQUIRED', 'The Owner must retain access to this account.');
    }

    const membership = await AccountMembership.findOne({ accountId, userId: targetId }).session(session);
    if (!role && (!membership || membership.status === 'revoked')) return false;
    const currentRole = getCanonicalAccountRole(account, targetId, membership?.role);
    if (expectedRole && (!membership || membership.status === 'revoked' || currentRole !== expectedRole)) {
      throw accessError(409, 'ACCOUNT_MEMBER_CHANGED', 'This member’s access changed. Close the dialog and review the updated member list.');
    }
    if (grantOnly && membership?.status === 'active') {
      if (currentRole === role) return false;
      throw accessError(409, 'ACCOUNT_MEMBER_EXISTS', 'This user already has access. Change their role in the member list.');
    }

    if (role) {
      target ||= await User.findById(targetId).select('+twoFactorSecret').session(session);
      if (!target || target.isActive === false) {
        throw accessError(409, 'ACCOUNT_MEMBER_INACTIVE', 'The user must exist and be active.');
      }
      if (role === 'administrator' && !hasTwoFactor(target)) {
        throw accessError(409, 'OWNER_2FA_SETUP_REQUIRED', 'The user must enable 2FA before being granted Administrator access.');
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

async function findTransferAdministrators(ownerId, { targetId, session } = {}) {
  const accounts = await applySession(Account.find({
    owner: ownerId, isActive: true, membershipMode: 'canonical'
  }).select('_id').lean(), session);
  if (!accounts.length) return [];

  // A legacy co-owner membership is an Administrator when someone else owns the account.
  const memberships = AccountMembership.aggregate([
    { $match: {
      accountId: { $in: accounts.map(({ _id }) => _id) },
      userId: targetId || { $ne: ownerId },
      status: 'active',
      role: { $in: ['administrator', 'owner'] }
    } },
    { $group: { _id: '$userId', accounts: { $addToSet: '$accountId' } } },
    { $match: { $expr: { $eq: [{ $size: '$accounts' }, accounts.length] } } },
    { $project: { _id: 1 } }
  ]);
  return applySession(memberships, session);
}

async function listOwnershipTransferCandidates(ownerId) {
  const administrators = await findTransferAdministrators(ownerId);
  return User.find({
    _id: { $in: administrators.map(({ _id }) => _id) },
    isActive: { $ne: false },
    twoFactorEnabled: true,
    twoFactorSecret: { $type: 'string', $ne: '' }
  }).select('name email').sort({ name: 1, email: 1 }).lean();
}

async function transferAccountOwnership({ accountId, targetId, actor, auth, code }) {
  return runAtomicMutation(async (session) => {
    const account = await lockCanonicalAccount(accountId, session);
    await verifyAccountManagementStepUp({ account, actor, auth, code, session, primaryOnly: true });

    const targetMembership = await AccountMembership.findOne({
      accountId, userId: targetId, status: 'active'
    }).session(session);
    if (getCanonicalAccountRole(account, targetId, targetMembership?.role) !== 'administrator') {
      throw accessError(409, 'ACCOUNT_TRANSFER_ADMINISTRATOR_REQUIRED',
        'Choose an active Administrator on this account. Promote an Editor to Administrator before transferring ownership.');
    }
    const target = await User.findById(targetId).select('+twoFactorSecret').session(session);
    if (!target || target.isActive === false || !hasTwoFactor(target)) {
      throw accessError(409, 'ACCOUNT_TRANSFER_TARGET_INELIGIBLE', 'The new Owner must have an active login and 2FA enabled.');
    }
    const eligible = await findTransferAdministrators(actor._id, { targetId: target._id, session });
    if (!eligible.length) {
      throw accessError(409, 'ACCOUNT_TRANSFER_ACCESS_INCOMPLETE',
        'The new Owner must have active Administrator access on every account you own that uses account roles.');
    }

    try {
      await Account.updateOne({ _id: accountId }, {
        $set: { owner: target._id, email: target.email }
      }, { session, runValidators: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
      throw accessError(409, 'ACCOUNT_TRANSFER_NAME_CONFLICT',
        'This Administrator already owns an account with this name. Rename this account before transferring ownership.');
    }

    await AccountMembership.updateOne({ accountId, userId: actor._id, status: 'active', role: 'owner' }, {
      $set: { role: 'administrator', grantedBy: actor._id }
    }, { session });
    targetMembership.role = 'owner';
    targetMembership.grantedBy = actor._id;
    await targetMembership.save({ session });

    await preserveAccountReportTokens({ accountId, previousOwnerId: actor._id, nextOwnerId: target._id, session });
    await invalidateMembershipSessions(actor._id, accountId, 'administrator', session);
    await invalidateMembershipSessions(target._id, accountId, 'owner', session);
  }, { requireTransaction: true });
}

module.exports = {
  createCanonicalAccount, changeAccountMembership, listOwnershipTransferCandidates, transferAccountOwnership, invalidateMembershipSessions,
  invalidateLegacyAccountSessions, verifyAccountManagementStepUp, accessError
};
