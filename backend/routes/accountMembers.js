const express = require('express');
const mongoose = require('mongoose');
const AccountMembership = require('../models/AccountMembership');
const { requireAccountAccess } = require('../middleware/auth');
const { sameId, canManageAccount, getAccountAccess, getCanonicalAccountRole, needsAccountTwoFactor } = require('../services/accountAuthorizationService');
const { changeAccountMembership, listOwnershipTransferCandidates, transferAccountOwnership } = require('../services/accountMembershipService');
const { logSecurityEvent } = require('../services/securityAuditService');

const router = express.Router({ mergeParams: true });
const assignableRoles = ['administrator', 'editor'];

router.get('/', async (req, res) => {
  try {
    const access = await getAccountAccess(req.user, req.params.id);
    if (!access) {
      return res.status(403).json({ code: 'ACCOUNT_SCOPE', message: 'You do not have access to this account.' });
    }
    const { account, role } = access;
    if (account.membershipMode !== 'canonical') {
      return res.status(404).json({ code: 'ACCOUNT_MEMBERSHIP_UNAVAILABLE', message: 'Account membership is unavailable.' });
    }
    if (!canManageAccount(role)) {
      return res.status(403).json({
        code: 'ACCOUNT_OWNER_REQUIRED', message: 'Only an Owner or Administrator may view account members.'
      });
    }
    if (needsAccountTwoFactor(account, role) && (!req.user.twoFactorEnabled || !req.auth.twoFactorVerified)) {
      return res.status(403).json({
        code: 'OWNER_2FA_SESSION_REQUIRED', message: 'Sign in with 2FA to view account members.'
      });
    }
    const members = await AccountMembership.find({ accountId: account._id, status: { $ne: 'revoked' } })
      .select('userId role status').populate('userId', 'name email isActive twoFactorEnabled').lean();
    res.json({ members: members.map(({ _id, userId: user, role: memberRole, status }) => ({
      id: _id,
      userId: user?._id, name: user?.name, email: user?.email,
      role: getCanonicalAccountRole(account, user?._id, memberRole),
      status, isActive: user?.isActive !== false && Boolean(user), twoFactorEnabled: user?.twoFactorEnabled === true,
      isPrimary: sameId(account.owner, user?._id)
    })) });
  } catch {
    res.status(500).json({ message: 'Failed to load account members.' });
  }
});

router.get('/transfer-candidates', async (req, res) => {
  try {
    const access = await getAccountAccess(req.user, req.params.id);
    if (!access || access.account.membershipMode !== 'canonical' || access.role !== 'owner') {
      return res.status(403).json({ code: 'PRIMARY_OWNER_REQUIRED', message: 'Only the Owner can view transfer candidates.' });
    }
    if (req.auth.source !== 'cookie' || !req.user.twoFactorEnabled || !req.auth.twoFactorVerified) {
      return res.status(403).json({ code: 'OWNER_2FA_SESSION_REQUIRED', message: 'Sign in with 2FA to view transfer candidates.' });
    }
    res.set('Cache-Control', 'no-store').json({ candidates: await listOwnershipTransferCandidates(req.user._id) });
  } catch {
    res.status(500).json({ message: 'Failed to load transfer candidates.' });
  }
});

router.use((req, res, next) => {
  if (!sameId(req.user.accountId, req.params.id)) {
    return res.status(403).json({ code: 'ACCOUNT_SCOPE', message: 'Select this account first.' });
  }
  next();
}, requireAccountAccess, (req, res, next) => {
  if (req.currentAccount.membershipMode !== 'canonical') {
    return res.status(404).json({ code: 'ACCOUNT_MEMBERSHIP_UNAVAILABLE', message: 'Account membership is unavailable.' });
  }
  if (req.accountRole !== 'owner') {
    return res.status(403).json({
      code: 'PRIMARY_OWNER_REQUIRED', message: 'Only the Owner can change account access.'
    });
  }
  next();
});

async function changeMember(req, res, { role, targetEmail, grantOnly }) {
  const targetId = req.params.userId;
  if (!targetEmail && !mongoose.isValidObjectId(targetId)) {
    return res.status(400).json({ message: 'Invalid user ID.' });
  }
  const expectedRole = req.body?.expectedRole;
  if (expectedRole !== undefined && !assignableRoles.includes(expectedRole)) {
    return res.status(400).json({ code: 'ACCOUNT_ROLE_INVALID', message: 'Choose Administrator or Editor.' });
  }

  try {
    const changedUserId = await changeAccountMembership({
      accountId: req.currentAccount._id, targetId, targetEmail, grantOnly, expectedRole,
      actor: req.user, auth: req.auth, code: req.body?.twoFactorToken, role
    });
    if (changedUserId) {
      logSecurityEvent('account_membership_changed', {
        accountId: req.currentAccount._id, actorId: req.user.id, userId: changedUserId, role
      });
    }
    res.status(204).end();
  } catch (error) {
    res.status(error.statusCode || 500).json({
      code: error.statusCode ? error.code : undefined,
      message: error.statusCode ? error.message : 'Failed to change account membership.'
    });
  }
}

router.post('/owners', (req, res) => {
  res.status(410).json({
    code: 'ACCOUNT_OWNER_GRANT_DISABLED', message: 'This account already has an Owner. Grant Administrator access.'
  });
});

function grantByEmail(req, res, { role, grantOnly, emailErrorCode }) {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ code: emailErrorCode, message: 'Enter a valid email address.' });
  }
  return changeMember(req, res, { targetEmail: email, role, grantOnly });
}

router.post('/', (req, res) => {
  const role = req.body?.role;
  if (!assignableRoles.includes(role)) {
    return res.status(400).json({ code: 'ACCOUNT_ROLE_INVALID', message: 'Choose Administrator or Editor.' });
  }
  return grantByEmail(req, res, { role, grantOnly: true, emailErrorCode: 'ACCOUNT_MEMBER_EMAIL_REQUIRED' });
});

router.post('/administrators', (req, res) => grantByEmail(req, res, {
  role: 'administrator', emailErrorCode: 'ACCOUNT_ADMINISTRATOR_EMAIL_REQUIRED'
}));

router.post('/:userId/transfer-ownership', async (req, res) => {
  const targetId = req.params.userId;
  if (!mongoose.isValidObjectId(targetId)) return res.status(400).json({ message: 'Invalid user ID.' });
  const accountId = req.currentAccount._id;
  try {
    await transferAccountOwnership({ accountId, targetId, actor: req.user, auth: req.auth, code: req.body?.twoFactorToken });
    logSecurityEvent('account_ownership_transferred', { accountId, actorId: req.user.id, userId: targetId, role: 'owner' });
    res.status(204).end();
  } catch (error) {
    res.status(error.statusCode || 500).json({
      code: error.statusCode ? error.code : undefined,
      message: error.statusCode ? error.message : 'Failed to transfer account ownership.'
    });
  }
});

router.put('/:userId', (req, res) => {
  const role = req.body?.role;
  if (!assignableRoles.includes(role)) {
    return res.status(400).json({ code: 'ACCOUNT_ROLE_INVALID', message: 'Choose Administrator or Editor.' });
  }
  return changeMember(req, res, { role });
});
router.delete('/:userId', (req, res) => changeMember(req, res, { role: null }));

module.exports = router;
