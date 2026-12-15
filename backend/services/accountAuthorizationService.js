const mongoose = require('mongoose');
const Account = require('../models/Account');
const AccountMembership = require('../models/AccountMembership');

const isLegacyOwner = (user) => ['owner', 'admin'].includes(user.role);

const isSystemAdmin = (user) => user.systemRole === 'platform_admin'
  || (user.systemRole === undefined && isLegacyOwner(user));

const systemSessionAuthorized = (user, auth) => isSystemAdmin(user)
  && (user.systemRole === undefined || (user.twoFactorEnabled === true && auth?.twoFactorVerified === true));

const sameId = (first, second) => Boolean(first && second && String(first) === String(second));

// Previously granted co-owners retain operational access under the new role.
const getCanonicalAccountRole = (account, userId, role) =>
  role === 'owner' && !sameId(account.owner, userId) ? 'administrator' : role;

const canManageAccount = (role) => role === 'owner' || role === 'administrator';

const legacyAccessFilter = (user) => isLegacyOwner(user)
  ? { owner: user._id }
  : { 'sharedUsers.user': user._id };

async function getAccountAccess(user, accountId) {
  if (user.isActive === false || !mongoose.isValidObjectId(accountId)) return null;
  const account = await Account.findOne({ _id: accountId, isActive: true })
    .select('_id name owner membershipMode membershipRevision').lean();
  if (!account) return null;

  if (account.membershipMode === 'canonical') {
    const member = await AccountMembership.findOne({ accountId, userId: user._id, status: 'active' })
      .select('role').lean();
    return member ? { account, role: getCanonicalAccountRole(account, user._id, member.role) } : null;
  }

  const hasAccess = await Account.exists({
    _id: accountId, membershipMode: { $ne: 'canonical' }, isActive: true, ...legacyAccessFilter(user)
  });
  return hasAccess ? { account, role: isLegacyOwner(user) ? 'owner' : 'editor' } : null;
}

async function listAccessibleAccounts(user) {
  if (user.isActive === false) return [];
  const memberships = await AccountMembership.find({ userId: user._id, status: 'active' })
    .select('accountId role').lean();
  const roleByAccount = new Map(memberships.map(({ accountId, role }) => [String(accountId), role]));
  const accounts = await Account.find({ isActive: true, $or: [
    { membershipMode: 'canonical', _id: { $in: memberships.map(({ accountId }) => accountId) } },
    { membershipMode: { $ne: 'canonical' }, ...legacyAccessFilter(user) }
  ] }).select('_id name owner membershipMode').sort({ createdAt: 1, _id: 1 }).lean();

  return accounts.map((account) => ({
    ...account,
    effectiveRole: account.membershipMode === 'canonical'
      ? getCanonicalAccountRole(account, user._id, roleByAccount.get(String(account._id)))
      : (isLegacyOwner(user) ? 'owner' : 'editor')
  }));
}

const needsAccountTwoFactor = (account, role) => account?.membershipMode === 'canonical' && canManageAccount(role);

module.exports = {
  getAccountAccess, getCanonicalAccountRole, canManageAccount, listAccessibleAccounts,
  isLegacyOwner, isSystemAdmin, systemSessionAuthorized, needsAccountTwoFactor, sameId
};
