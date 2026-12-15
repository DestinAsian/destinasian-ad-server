const express = require('express');
const { createHash, randomBytes } = require('node:crypto');
const Account = require('../models/Account');
const { sameId, canManageAccount } = require('../services/accountAuthorizationService');
const { verifyAccountManagementStepUp } = require('../services/accountMembershipService');
const { activeLegacyIssuer } = require('../services/reportTokenAuthorizationService');
const { runAtomicMutation } = require('../services/transactionService');
const ReportToken = require('../models/ReportToken');
const User = require('../models/User');
const { protect, requireOwnerWith2FA, requireAccountAccess, requireFreshOwnerTwoFactor } = require('../middleware/auth');
const { JWT_SECRET } = require('../config/authSecurity');
const { parseReportQuery, loadReport, paginate, reportError, utcDate, DAY } = require('../services/performanceReportService');

const router = express.Router();
const digest = (token) => createHash('sha256').update(token).digest('hex');
const TOKEN_LIFETIME = 90 * DAY;
const objectId = /^[a-f\d]{24}$/i;
function respond(handler) {
  return (req, res, next) => Promise.resolve().then(() => handler(req, res, next)).catch((error) => {
    if (!error.statusCode || typeof error.code !== 'string') {
      console.error('[Reports]', error.name);
      return res.status(500).json({ code: 'REPORT_FAILED', message: 'The report could not be processed.' });
    }
    return res.status(error.statusCode).json({ code: error.code, message: error.message,
      ...(error.missingDates ? { missingDates: error.missingDates } : {}) });
  });
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const readPerformance = respond(async (req, res) => {
  const token = /^Bearer (addy_report_[A-Za-z0-9_-]{43})$/i.exec(req.get('Authorization') || '')?.[1];
  if (!token) throw reportError(401, 'REPORT_TOKEN_REQUIRED', 'A reporting integration token is required.');
  let record = await ReportToken.findOne({
    digest: digest(token), revokedAt: null, expiresAt: { $gt: new Date() }
  }).select('account owner kind approvedBy approvedAt').lean();
  if (!record) throw reportError(401, 'REPORT_TOKEN_INVALID', 'The reporting token is invalid or expired.');

  const { accountId } = req.params;
  if (accountId !== undefined && !objectId.test(accountId)) {
    throw reportError(400, 'REPORT_ACCOUNT_INVALID', 'Use a valid account ID in the report API URL.');
  }
  if (accountId !== undefined && accountId.toLowerCase() !== String(record.account)) {
    throw reportError(403, 'REPORT_ACCOUNT_SCOPE', 'The reporting token does not belong to the account in this URL.');
  }
  if ('accountId' in req.query) {
    throw reportError(400, 'REPORT_ACCOUNT_SCOPE', 'Use the account-specific URL with a matching reporting token.');
  }
  const account = await Account.findOne({ _id: record.account, isActive: true }).select('name owner').lean();
  if (account && record.kind !== 'account') {
    // An ownership transfer can approve or revoke a legacy token while loading the account.
    record = await ReportToken.findOne({
      _id: record._id, revokedAt: null, expiresAt: { $gt: new Date() }
    }).select('account owner kind approvedBy approvedAt').lean();
  }
  if (!account || !record) throw reportError(401, 'REPORT_TOKEN_INVALID', 'The reporting token is invalid or expired.');
  const allowed = record.kind === 'account'
    ? Boolean(record.approvedBy && record.approvedAt)
    : Boolean(sameId(account.owner, record.owner) && await User.exists(activeLegacyIssuer(record.owner)));
  if (!allowed) throw reportError(401, 'REPORT_TOKEN_INVALID', 'The reporting token is invalid or expired.');

  const query = parseReportQuery(req.query);
  const report = await loadReport(account, query);
  res.json(paginate(report, query, JWT_SECRET));
});

router.get(['/accounts/:accountId/performance', '/performance'], readPerformance);

function requireReportingSession(req, res, next) {
  if (req.auth?.source !== 'cookie' || req.auth?.purpose || req.auth?.setupOnly) {
    return res.status(403).json({
      code: 'REPORT_OWNER_SESSION_REQUIRED', message: 'Sign in as an Owner or Administrator to manage reporting.'
    });
  }
  next();
}

function requireExpectedAccount(req, res, next) {
  if (req.body?.expectedAccountId !== String(req.currentAccount._id)) {
    return res.status(409).json({ code: 'REPORT_ACCOUNT_CHANGED', message: 'The selected account changed. Reload the integrations page.' });
  }
  next();
}

const isCanonical = (req) => req.currentAccount.membershipMode === 'canonical';
const isLegacyIssuer = (req) => sameId(req.currentAccount.owner, req.user._id) && req.user.role === 'owner';

function requireReportingManager(req, res, next) {
  if (!canManageAccount(req.accountRole)) {
    return res.status(403).json({
      code: 'REPORT_OWNER_REQUIRED', message: 'Only an Owner or Administrator of this account can manage reporting.'
    });
  }
  if (isCanonical(req)) return next();
  return requireOwnerWith2FA(req, res, next);
}

const accountTokens = (req) => ({
  account: req.currentAccount._id,
  $or: [
    { kind: 'account' },
    ...(isLegacyIssuer(req) ? [{ kind: { $ne: 'account' }, owner: req.user._id }] : [])
  ]
});

function reportMutation(action) {
  return [requireExpectedAccount, respond((req, res, next) => {
    if (isCanonical(req)) return next();
    return requireFreshOwnerTwoFactor(req, res, next);
  }), respond(async (req, res) => {
    const result = isCanonical(req)
      ? await runAtomicMutation(async (session) => {
        // Recheck the acting member under the same account lock used by membership changes.
        const account = await Account.findOneAndUpdate({
          _id: req.currentAccount._id, membershipMode: 'canonical', isActive: true
        }, { $inc: { membershipRevision: 1 } }, { session }).select('owner');
        if (!account) throw reportError(409, 'REPORT_ACCOUNT_CHANGED', 'The selected account changed.');
        await verifyAccountManagementStepUp({
          account, actor: req.user, auth: req.auth, code: req.body?.twoFactorToken, session
        });
        return action(req, session);
      }, { requireTransaction: true })
      : await action(req, null);
    if (!result) return res.status(204).end();
    res.status(201).json(result);
  })];
}

router.use('/admin', protect, requireReportingSession, requireAccountAccess, requireReportingManager);

router.get('/admin', respond(async (req, res) => {
  const records = await ReportToken.find(accountTokens(req))
    .sort({ createdAt: -1 }).select('label expiresAt createdAt kind revokedAt').lean();
  const tokens = records.map((record) => ({
    ...record,
    canAdopt: !record.revokedAt && record.kind !== 'account' && record.expiresAt > new Date()
  }));
  res.json({ tokens, lastClosedDate: utcDate(Date.now() - DAY) });
}));

router.post('/admin/tokens', ...reportMutation(async (req, session) => {
  const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  if (!label || label.length > 80) throw reportError(400, 'REPORT_TOKEN_LABEL', 'Enter a name of up to 80 characters.');
  const token = 'addy_report_' + randomBytes(32).toString('base64url');
  const [record] = await ReportToken.create([{
    label, digest: digest(token), account: req.currentAccount._id, owner: req.user._id,
    expiresAt: new Date(Date.now() + TOKEN_LIFETIME),
    ...(isCanonical(req) ? { kind: 'account', approvedBy: req.user._id, approvedAt: new Date() } : {})
  }], { session });
  return { token, id: record.id, label: record.label, expiresAt: record.expiresAt, kind: record.kind, canAdopt: !record.kind };
}));

router.post('/admin/tokens/:id/adopt', ...reportMutation(async (req, session) => {
  if (!objectId.test(req.params.id) || !isLegacyIssuer(req)
    || !await User.exists(activeLegacyIssuer(req.user._id)).session(session)) {
    throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'Only a currently valid token issued by you can be approved.');
  }
  const filter = {
    _id: req.params.id, account: req.currentAccount._id, owner: req.user._id,
    expiresAt: { $gt: new Date() }, revokedAt: null
  };
  const result = await ReportToken.updateOne(
    { ...filter, kind: { $ne: 'account' } },
    { $set: { kind: 'account', approvedBy: req.user._id, approvedAt: new Date() } }, { session }
  );
  if (!result.matchedCount && !await ReportToken.exists({ ...filter, kind: 'account' }).session(session)) {
    throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'Only a currently valid token issued by you can be approved.');
  }
}));

router.delete('/admin/tokens/:id', ...reportMutation(async (req, session) => {
  if (!objectId.test(req.params.id)) throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'The token was not found.');
  const result = await ReportToken.updateOne(
    { ...accountTokens(req), _id: req.params.id, revokedAt: null },
    { $set: { revokedAt: new Date() } }, { session }
  );
  if (!result.matchedCount) throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'The token was not found.');
}));

router.delete('/admin/tokens/:id/record', ...reportMutation(async (req, session) => {
  if (!objectId.test(req.params.id)) throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'The token was not found.');
  const result = await ReportToken.deleteOne({ ...accountTokens(req), _id: req.params.id }, { session });
  if (!result.deletedCount) throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'The token was not found.');
}));

module.exports = router;
