const express = require('express');
const { createHash, randomBytes } = require('node:crypto');
const Account = require('../models/Account');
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
  const record = await ReportToken.findOne({
    digest: digest(token), revokedAt: null, expiresAt: { $gt: new Date() }
  }).select('account owner').lean();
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
  const [account, owner] = await Promise.all([
    Account.findOne({ _id: record.account, owner: record.owner, isActive: true }).select('name').lean(),
    User.exists({ _id: record.owner, role: { $in: ['owner', 'admin'] }, isActive: { $ne: false }, twoFactorEnabled: true })
  ]);
  if (!account || !owner) throw reportError(401, 'REPORT_TOKEN_INVALID', 'The reporting token is invalid or expired.');

  const query = parseReportQuery(req.query);
  const report = await loadReport(account, query);
  res.json(paginate(report, query, JWT_SECRET));
});

router.get(['/accounts/:accountId/performance', '/performance'], readPerformance);

function requireOwnerSession(req, res, next) {
  if (req.auth?.source !== 'cookie' || req.auth?.purpose || req.auth?.setupOnly) {
    return res.status(403).json({ code: 'REPORT_OWNER_SESSION_REQUIRED', message: 'Sign in as an owner to manage reporting.' });
  }
  next();
}

function requireExpectedAccount(req, res, next) {
  if (req.body?.expectedAccountId !== String(req.currentAccount._id)) {
    return res.status(409).json({ code: 'REPORT_ACCOUNT_CHANGED', message: 'The selected account changed. Reload the integrations page.' });
  }
  next();
}

router.use('/admin', protect, requireOwnerSession, requireOwnerWith2FA, requireAccountAccess);

router.get('/admin', respond(async (req, res) => {
  const tokens = await ReportToken.find({ account: req.currentAccount._id, owner: req.user._id, revokedAt: null })
    .sort({ createdAt: -1 }).select('label expiresAt createdAt').lean();
  res.json({ tokens, lastClosedDate: utcDate(Date.now() - DAY) });
}));

router.post('/admin/tokens', requireExpectedAccount, respond(requireFreshOwnerTwoFactor), respond(async (req, res) => {
  const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
  if (!label || label.length > 80) throw reportError(400, 'REPORT_TOKEN_LABEL', 'Enter a name of up to 80 characters.');
  const token = 'addy_report_' + randomBytes(32).toString('base64url');
  const record = await ReportToken.create({ label, digest: digest(token), account: req.currentAccount._id,
    owner: req.user._id, expiresAt: new Date(Date.now() + TOKEN_LIFETIME) });
  res.status(201).json({ token, id: record.id, label: record.label, expiresAt: record.expiresAt });
}));

router.delete('/admin/tokens/:id', requireExpectedAccount, respond(requireFreshOwnerTwoFactor), respond(async (req, res) => {
  if (!objectId.test(req.params.id)) throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'The token was not found.');
  const result = await ReportToken.updateOne(
    { _id: req.params.id, account: req.currentAccount._id, owner: req.user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
  if (!result.matchedCount) throw reportError(404, 'REPORT_TOKEN_NOT_FOUND', 'The token was not found.');
  res.status(204).end();
}));

module.exports = router;
