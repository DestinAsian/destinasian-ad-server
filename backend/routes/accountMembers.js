const express = require('express');
const mongoose = require('mongoose');
const AccountMembership = require('../models/AccountMembership');
const { requireAccountAccess } = require('../middleware/auth');
const { sameId } = require('../services/accountAuthorizationService');
const { changeAccountMembership } = require('../services/accountMembershipService');
const { logSecurityEvent } = require('../services/securityAuditService');

const router = express.Router({ mergeParams: true });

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
    return res.status(403).json({ code: 'ACCOUNT_OWNER_REQUIRED', message: 'Only an Owner may manage account members.' });
  }
  next();
});

router.get('/', async (req, res) => {
  try {
    const members = await AccountMembership.find({ accountId: req.currentAccount._id, status: { $ne: 'revoked' } })
      .select('userId role status').populate('userId', 'name email isActive twoFactorEnabled').lean();
    res.json({ members: members.map(({ userId: user, role, status }) => ({
      userId: user?._id, name: user?.name, email: user?.email,
      role, status, isActive: user?.isActive !== false && Boolean(user), twoFactorEnabled: user?.twoFactorEnabled === true,
      isPrimary: sameId(req.currentAccount.owner, user?._id)
    })) });
  } catch {
    res.status(500).json({ message: 'Failed to load account members.' });
  }
});

async function changeMember(req, res, { role, targetEmail, expectedRole }) {
  const targetId = req.params.userId;
  if (!targetEmail && !mongoose.isValidObjectId(targetId)) {
    return res.status(400).json({ message: 'Invalid user ID.' });
  }

  try {
    const changedUserId = await changeAccountMembership({
      accountId: req.currentAccount._id, targetId, targetEmail, expectedRole,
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
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ code: 'ACCOUNT_OWNER_EMAIL_REQUIRED', message: 'Enter a valid email address.' });
  }
  return changeMember(req, res, { targetEmail: email, role: 'owner' });
});

router.delete('/owners/:userId', (req, res) => changeMember(req, res, { role: 'editor', expectedRole: 'owner' }));

router.put('/:userId', (req, res) => {
  if (!['owner', 'editor'].includes(req.body?.role)) {
    return res.status(400).json({ code: 'ACCOUNT_ROLE_INVALID', message: 'Choose Owner or Editor.' });
  }
  return changeMember(req, res, { role: req.body.role });
});
router.delete('/:userId', (req, res) => changeMember(req, res, { role: null }));

module.exports = router;
