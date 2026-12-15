const mongoose = require('mongoose');
const Account = require('../models/Account');
const Campaign = require('../models/Campaign');
const AdUnit = require('../models/AdUnit');
const Inventory = require('../models/Inventory');
const AdDailyStat = require('../models/AdDailyStat');
const User = require('../models/User');
const {
  getAccountAccess, listAccessibleAccounts, needsAccountTwoFactor, canManageAccount
} = require('../services/accountAuthorizationService');
const { createCanonicalAccount, invalidateMembershipSessions, accessError } = require('../services/accountMembershipService');
const { runAtomicMutation } = require('../services/transactionService');

const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');
const normalizeRole = (role) => {
  if (role === 'owner' || role === 'admin') return 'owner';
  return 'editor';
};
const normalizeAccessLevel = (value) => (value === 'owner' ? 'owner' : 'editor');

const toIdString = (value) => (value ? String(value) : null);

const ensureObjectId = (value) => {
  if (!mongoose.Types.ObjectId.isValid(String(value || ''))) {
    return null;
  }
  return new mongoose.Types.ObjectId(String(value));
};

function canUseAccount(req, account, role) {
  return !needsAccountTwoFactor(account, role)
    || (req.user.twoFactorEnabled && req.auth.twoFactorVerified);
}

const populateAccount = (query) => query.populate('owner', 'name email')
  .populate('sharedUsers.user', 'name email role isActive');

const findAccessibleAccountById = async (accountId, req) => {
  const access = await getAccountAccess(req.user, accountId);
  if (!access || !canUseAccount(req, access.account, access.role)) return null;
  const account = await populateAccount(Account.findOne({
    _id: accountId, isActive: true,
    ...(access.account.membershipMode === 'canonical' ? { membershipRevision: access.account.membershipRevision } : {})
  }));
  if (account) account.$locals.effectiveRole = access.role;
  return account;
};

const formatSharedUsers = (sharedUsers = []) => {
  return sharedUsers.map((entry) => ({
    userId: entry.user?._id || entry.user,
    name: entry.user?.name || null,
    email: entry.email,
    role: entry.user?.role || null,
    isActive: entry.user?.isActive !== false,
    accessLevel: normalizeAccessLevel(entry.accessLevel),
    addedAt: entry.addedAt || null,
    addedBy: entry.addedBy || null
  }));
};

const formatAccount = ({ account, viewerUserId, summaryByAccountId = new Map() }) => {
  const summary = summaryByAccountId.get(toIdString(account._id)) || {
    campaignCount: 0,
    activeCampaignCount: 0,
    inventoryCount: 0,
    adUnitCount: 0,
    sharedUsersCount: Array.isArray(account.sharedUsers) ? account.sharedUsers.length : 0,
    impressions: 0,
    clicks: 0,
    revenue: 0
  };

  return {
    _id: account._id,
    name: account.name,
    membershipMode: account.membershipMode || 'legacy',
    effectiveRole: account.$locals.effectiveRole,
    owner: account.owner
      ? {
          _id: account.owner._id,
          name: account.owner.name,
          email: account.owner.email
        }
      : null,
    email: account.email,
    accessLevel: account.membershipMode === 'canonical'
      ? account.$locals.effectiveRole
      : account.getAccessLevelForUser(viewerUserId),
    sharedUsers: formatSharedUsers(account.sharedUsers || []),
    summary,
    isActive: account.isActive !== false,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt
  };
};

const loadSummaryByAccountIds = async (accountIds = []) => {
  if (!Array.isArray(accountIds) || accountIds.length === 0) {
    return new Map();
  }

  const [campaignStats, inventoryStats, adUnitStats, reportStats] = await Promise.all([
    Campaign.aggregate([
      { $match: { account: { $in: accountIds } } },
      {
        $group: {
          _id: '$account',
          campaignCount: { $sum: 1 },
          activeCampaignCount: {
            $sum: {
              $cond: [{ $eq: ['$status', 'active'] }, 1, 0]
            }
          }
        }
      }
    ]),
    Inventory.aggregate([
      { $match: { account: { $in: accountIds } } },
      { $group: { _id: '$account', inventoryCount: { $sum: 1 } } }
    ]),
    AdUnit.aggregate([
      { $match: { account: { $in: accountIds } } },
      { $group: { _id: '$account', adUnitCount: { $sum: 1 } } }
    ]),
    AdDailyStat.aggregate([
      { $match: { account: { $in: accountIds } } },
      {
        $group: {
          _id: '$account',
          impressions: { $sum: '$impressions' },
          clicks: { $sum: '$clicks' },
          revenue: { $sum: '$revenue' }
        }
      }
    ])
  ]);

  const summaryById = new Map();
  for (const accountId of accountIds) {
    summaryById.set(toIdString(accountId), {
      campaignCount: 0,
      activeCampaignCount: 0,
      inventoryCount: 0,
      adUnitCount: 0,
      sharedUsersCount: 0,
      impressions: 0,
      clicks: 0,
      revenue: 0
    });
  }

  const mergeRows = (rows, fields) => {
    rows.forEach((row) => {
      const key = toIdString(row._id);
      if (!summaryById.has(key)) return;
      summaryById.set(key, {
        ...summaryById.get(key),
        ...fields.reduce((acc, field) => {
          acc[field] = row[field] || 0;
          return acc;
        }, {})
      });
    });
  };

  mergeRows(campaignStats, ['campaignCount', 'activeCampaignCount']);
  mergeRows(inventoryStats, ['inventoryCount']);
  mergeRows(adUnitStats, ['adUnitCount']);
  mergeRows(reportStats, ['impressions', 'clicks', 'revenue']);

  return summaryById;
};

const getAccessibleAccounts = async (req) => {
  const access = (await listAccessibleAccounts(req.user)).filter((account) =>
    canUseAccount(req, account, account.effectiveRole));
  const roles = new Map(access.map((account) => [String(account._id), account.effectiveRole]));
  const accounts = await populateAccount(Account.find({
    _id: { $in: access.map((account) => account._id) }, isActive: true
  }).sort({ updatedAt: -1 }));
  for (const account of accounts) account.$locals.effectiveRole = roles.get(String(account._id));
  return accounts;
};

const ensureOwnerRole = (req, res) => {
  if (normalizeRole(req.user.role) !== 'owner') {
    res.status(403).json({ error: 'You do not have permission to perform this action.' });
    return false;
  }
  return true;
};

const ensureAccountOwnership = (account, userId, res, message = 'Not authorized to manage this account') => {
  if (!account || toIdString(account.owner?._id || account.owner) !== toIdString(userId)) {
    res.status(403).json({ error: message });
    return false;
  }
  return true;
};

// Get all accounts for user (owned or shared) with overview summary
exports.getAllAccounts = async (req, res) => {
  try {
    const accounts = await getAccessibleAccounts(req);
    const accountIds = accounts.map((account) => account._id);
    const summaryByAccountId = await loadSummaryByAccountIds(accountIds);

    const payload = accounts.map((account) => {
      const key = toIdString(account._id);
      const summary = summaryByAccountId.get(key) || {};
      return formatAccount({
        account,
        viewerUserId: req.user.id,
        summaryByAccountId: new Map([[key, { ...summary, sharedUsersCount: (account.sharedUsers || []).length }]])
      });
    });

    res.json({ accounts: payload });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Create account (owner only)
exports.createAccount = async (req, res) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const account = await createCanonicalAccount({ name, actor: req.user, auth: req.auth });
    await account.populate('owner', 'name email');
    account.$locals.effectiveRole = 'owner';
    res.status(201).json(formatAccount({ account, viewerUserId: req.user.id }));
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ error: 'Account name already exists for this owner' });
    }
    res.status(error.statusCode || 500).json({
      code: error.statusCode ? error.code : undefined,
      error: error.statusCode ? error.message : 'Failed to create account.'
    });
  }
};

// Get single account
exports.getAccount = async (req, res) => {
  try {
    const account = await findAccessibleAccountById(req.params.id, req);
    if (!account) return res.status(404).json({ error: 'Account not found' });

    const summaryByAccountId = await loadSummaryByAccountIds([account._id]);
    const key = toIdString(account._id);
    const mergedSummary = {
      ...(summaryByAccountId.get(key) || {}),
      sharedUsersCount: (account.sharedUsers || []).length
    };

    res.json(
      formatAccount({
        account,
        viewerUserId: req.user.id,
        summaryByAccountId: new Map([[key, mergedSummary]])
      })
    );
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Update account
exports.updateAccount = async (req, res) => {
  try {
    const account = await findAccessibleAccountById(req.params.id, req);
    if (!account) return res.status(404).json({ error: 'Account not found' });

    const canonical = account.membershipMode === 'canonical';
    if (canonical && (req.body.isActive !== undefined || !canManageAccount(account.$locals.effectiveRole))) {
      return res.status(403).json({
        error: 'Only an Owner or Administrator may rename this account. Account lifecycle changes are not available here.'
      });
    }
    const isOwnerOfAccount = toIdString(account.owner?._id || account.owner) === toIdString(req.user.id);
    const userRole = normalizeRole(req.user.role);
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';

    if (!name) {
      return res.status(400).json({ error: 'Account name is required' });
    }

    if (userRole !== 'owner' && !isOwnerOfAccount) {
      const disallowedFields = Object.keys(req.body).filter((field) => field !== 'name');
      if (disallowedFields.length > 0) {
        return res.status(403).json({
          error: 'Editors can only edit account name.'
        });
      }
    }

    if (userRole === 'owner' && isOwnerOfAccount) {
      if (req.body.isActive !== undefined) {
        account.isActive = Boolean(req.body.isActive);
      }
    }

    const duplicate = await Account.findOne({
      _id: { $ne: account._id },
      owner: account.owner,
      name,
      isActive: true
    });
    if (duplicate) {
      return res.status(409).json({ error: 'Account name already exists for this owner' });
    }

    if (canonical) {
      const revision = account.membershipRevision;
      const update = await Account.updateOne({
        _id: account._id, membershipMode: 'canonical', isActive: true, membershipRevision: revision
      }, { $set: { name } });
      if (!update.matchedCount) return res.status(409).json({ error: 'Account access changed. Reload and retry.' });
    } else {
      account.name = name;
      await account.save();
    }

    const refreshed = await findAccessibleAccountById(account._id, req);
    const summaryByAccountId = await loadSummaryByAccountIds([refreshed._id]);
    const key = toIdString(refreshed._id);
    const mergedSummary = {
      ...(summaryByAccountId.get(key) || {}),
      sharedUsersCount: (refreshed.sharedUsers || []).length
    };

    res.json(
      formatAccount({
        account: refreshed,
        viewerUserId: req.user.id,
        summaryByAccountId: new Map([[key, mergedSummary]])
      })
    );
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
};

// Delete account
exports.deleteAccount = async (req, res) => {
  try {
    if (!ensureOwnerRole(req, res)) return;

    const account = await Account.findOne({ _id: req.params.id, membershipMode: { $ne: 'canonical' } });
    if (!account || account.isActive === false) return res.status(404).json({ error: 'Account not found' });
    if (!ensureAccountOwnership(account, req.user.id, res, 'Not authorized to delete this account')) return;

    const [campaignCount, inventoryCount, adUnitCount, reportCount] = await Promise.all([
      Campaign.countDocuments({ account: account._id }),
      Inventory.countDocuments({ account: account._id }),
      AdUnit.countDocuments({ account: account._id }),
      AdDailyStat.countDocuments({ account: account._id })
    ]);

    if (campaignCount > 0 || inventoryCount > 0 || adUnitCount > 0 || reportCount > 0) {
      return res.status(400).json({
        error: 'Account cannot be deleted while it still has campaigns, inventories, ad units, or reports.'
      });
    }

    await Account.findByIdAndDelete(account._id);
    await User.updateMany(
      { accounts: account._id },
      { $pull: { accounts: account._id } }
    );

    res.json({ message: 'Account deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Get account with stats
exports.getAccountStats = async (req, res) => {
  try {
    const account = await findAccessibleAccountById(req.params.id, req);
    if (!account) return res.status(404).json({ error: 'Account not found' });

    const summaryByAccountId = await loadSummaryByAccountIds([account._id]);
    const summary = summaryByAccountId.get(toIdString(account._id)) || {
      campaignCount: 0,
      activeCampaignCount: 0,
      inventoryCount: 0,
      adUnitCount: 0,
      impressions: 0,
      clicks: 0,
      revenue: 0
    };

    res.json({
      ...account.toObject(),
      stats: {
        campaigns: summary.campaignCount || 0,
        activeCampaigns: summary.activeCampaignCount || 0,
        inventories: summary.inventoryCount || 0,
        adUnits: summary.adUnitCount || 0,
        impressions: summary.impressions || 0,
        clicks: summary.clicks || 0,
        revenue: summary.revenue || 0,
        sharedUsers: (account.sharedUsers || []).length
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

async function mutateLegacyShares(req, res, updateShares) {
  if (!ensureOwnerRole(req, res)) return;
  const accountId = ensureObjectId(req.params.id);
  if (!accountId) return res.status(400).json({ error: 'Invalid account ID.' });

  try {
    await runAtomicMutation(async (session) => {
      const account = await Account.findOneAndUpdate({
        _id: accountId, owner: req.user._id, isActive: true, membershipMode: { $ne: 'canonical' }
      }, { $inc: { membershipRevision: 1 } }, { session });
      if (!account) throw accessError(404, 'LEGACY_SHARE_UNAVAILABLE', 'This legacy account is unavailable for sharing.');

      const before = new Map(account.sharedUsers.map((entry) => [String(entry.user), entry.accessLevel]));
      await updateShares(account, session);
      const after = new Map(account.sharedUsers.map((entry) => [String(entry.user), entry.accessLevel]));
      await account.save({ session });

      const userIds = [...new Set([...before.keys(), ...after.keys()])].sort();
      for (const userId of userIds) {
        if (before.get(userId) !== after.get(userId)) {
          await invalidateMembershipSessions(userId, accountId, after.get(userId) || null, session);
        }
      }
    }, { requireTransaction: true });

    const account = await findAccessibleAccountById(accountId, req);
    const summaryByAccountId = await loadSummaryByAccountIds([accountId]);
    res.json({
      message: 'Account shared successfully',
      account: formatAccount({ account, viewerUserId: req.user.id, summaryByAccountId })
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      code: error.statusCode ? error.code : undefined,
      error: error.statusCode ? error.message : 'Failed to update account sharing.'
    });
  }
}

const makeShare = (user, actorId, accessLevel = 'editor') => ({
  user: user._id,
  email: user.email,
  accessLevel,
  addedBy: actorId
});

exports.shareAccount = (req, res) => mutateLegacyShares(req, res, async (account, session) => {
  const email = normalizeEmail(req.body.email);
  if (!email) throw accessError(400, 'SHARE_EMAIL_REQUIRED', 'A valid email is required.');
  const target = await User.findOne({ email, isActive: { $ne: false } }).session(session);
  if (!target) throw accessError(404, 'SHARE_USER_UNAVAILABLE', 'The user must exist and be active.');

  if ([account.owner, ...account.sharedUsers.map((entry) => entry.user)].some((id) => String(id) === target.id)) {
    throw accessError(409, 'SHARE_ALREADY_EXISTS', 'The user already has access to this account.');
  }
  account.sharedUsers.push(makeShare(target, req.user._id, normalizeAccessLevel(req.body.accessLevel)));
});

exports.syncAccountShares = (req, res) => mutateLegacyShares(req, res, async (account, session) => {
  if (!Array.isArray(req.body.userIds)) throw accessError(400, 'SHARE_USERS_REQUIRED', 'Provide a list of users.');
  const ids = [...new Set(req.body.userIds.map((id) => String(id).trim()))];
  if (ids.some((id) => !ensureObjectId(id) || id === String(account.owner))) {
    throw accessError(400, 'SHARE_USER_INVALID', 'Select valid users other than the Owner.');
  }
  const users = await User.find({ _id: { $in: ids }, isActive: { $ne: false } })
    .select('_id email').session(session);
  if (users.length !== ids.length) {
    throw accessError(400, 'SHARE_USER_UNAVAILABLE', 'One or more users are invalid or inactive.');
  }

  const existing = new Map(account.sharedUsers.map((entry) => [String(entry.user), entry]));
  account.sharedUsers = users.map((user) => {
    const entry = existing.get(user.id);
    return entry?.accessLevel === 'editor' ? entry : makeShare(user, req.user._id);
  });
});

exports.updateAccountShare = (req, res) => mutateLegacyShares(req, res, async (account) => {
  const entry = account.sharedUsers.find((share) => String(share.user) === req.params.userId);
  if (!entry) throw accessError(404, 'SHARE_NOT_FOUND', 'Shared user entry not found.');
  entry.accessLevel = normalizeAccessLevel(req.body.accessLevel);
});

exports.removeAccountShare = (req, res) => mutateLegacyShares(req, res, async (account) => {
  const remaining = account.sharedUsers.filter((entry) => String(entry.user) !== req.params.userId);
  if (remaining.length === account.sharedUsers.length) {
    throw accessError(404, 'SHARE_NOT_FOUND', 'Shared user entry not found.');
  }
  account.sharedUsers = remaining;
});
