const jwt = require('jsonwebtoken');
const User = require('../models/User');
const {
  getAccountAccess, isSystemAdmin, needsAccountTwoFactor, systemSessionAuthorized
} = require('../services/accountAuthorizationService');
const { verifyTotpToken, normalizeTotpToken } = require('../utils/twoFactor');
const { JWT_SECRET } = require('../config/authSecurity');
const { ACCESS_COOKIE_NAME } = require('../config/authCookies');

const normalizeRole = (role) => {
  if (role === 'owner' || role === 'admin') return 'owner';
  return 'editor';
};

const OWNER_2FA_ALLOWED_AUTH_PATHS = new Set([
  '/me',
  '/select-account',
  '/2fa/status',
  '/2fa/setup',
  '/2fa/verify-setup'
]);

const isAllowedOwnerSetupPath = (req) => {
  if (req.baseUrl !== '/api/auth') {
    return false;
  }

  return OWNER_2FA_ALLOWED_AUTH_PATHS.has(req.path);
};

// Protect routes - verify JWT
exports.protect = async (req, res, next) => {
  let token = req.cookies?.[ACCESS_COOKIE_NAME];
  let source = token ? 'cookie' : null;

  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    token = req.headers.authorization.split(' ')[1];
    source = 'bearer';
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route'
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.purpose) {
      return res.status(401).json({ success: false, message: 'Complete sign-in to access this route.' });
    }
    req.user = await User.findById(decoded.id);

    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'User not found'
      });
    }

    if (req.user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: 'Account is disabled'
      });
    }

    req.user.role = normalizeRole(req.user.role);
    req.user.accountId = decoded.accountId;
    req.auth = {
      setupOnly: Boolean(decoded.setupOnly),
      purpose: decoded.purpose || null,
      source,
      twoFactorVerified: decoded.twoFactorVerified === true
    };

    const tokenVersion = Number(decoded.tokenVersion || 0);
    const userTokenVersion = Number(req.user.tokenVersion || 0);
    if (tokenVersion !== userTokenVersion) {
      return res.status(401).json({
        success: false,
        message: 'Session expired. Please log in again.'
      });
    }

    const ownerNeedsSetup = isSystemAdmin(req.user) && req.user.twoFactorEnabled !== true;
    if (ownerNeedsSetup && !isAllowedOwnerSetupPath(req)) {
      return res.status(403).json({
        success: false,
        code: 'OWNER_2FA_SETUP_REQUIRED',
        message: 'Owner must complete 2FA setup before accessing this route.'
      });
    }

    if (req.auth.setupOnly && !isAllowedOwnerSetupPath(req)) {
      return res.status(403).json({
        success: false,
        code: 'OWNER_2FA_SETUP_REQUIRED',
        message: '2FA setup is required before accessing this route.'
      });
    }

    next();
  } catch (error) {
    const invalidCredential = ['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(error.name);
    if (!invalidCredential) {
      console.error('[Auth] Session verification unavailable:', error.name);
      return res.status(503).json({ success: false, message: 'Session verification is temporarily unavailable. Please retry.' });
    }
    return res.status(401).json({
      success: false,
      message: 'Not authorized to access this route'
    });
  }
};

exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `User role '${req.user.role}' is not authorized to access this route`
      });
    }
    next();
  };
};

exports.requireOwner = (req, res, next) => {
  if (!systemSessionAuthorized(req.user, req.auth)) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to perform this action.'
    });
  }

  next();
};

exports.requireOwnerWith2FA = (req, res, next) => {
  if (!systemSessionAuthorized(req.user, req.auth)) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to perform this action.'
    });
  }

  if (!req.user.twoFactorEnabled) {
    return res.status(403).json({
      success: false,
      code: 'OWNER_2FA_SETUP_REQUIRED',
      message: 'Owner must complete 2FA setup before accessing this route.'
    });
  }

  next();
};

exports.requireFreshOwnerTwoFactor = async (req, res, next) => {
  if (!systemSessionAuthorized(req.user, req.auth)) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to perform this action.'
    });
  }

  const normalizedToken = normalizeTotpToken(req.body?.twoFactorToken || req.headers['x-2fa-token']);
  if (!normalizedToken) {
    return res.status(403).json({
      success: false,
      code: 'OWNER_2FA_REQUIRED',
      message: 'Two-factor verification is required for this action.'
    });
  }

  const owner = await User.findById(req.user.id).select('+twoFactorSecret twoFactorEnabled');
  if (!owner || owner.twoFactorEnabled !== true || !owner.twoFactorSecret) {
    return res.status(403).json({
      success: false,
      code: 'OWNER_2FA_SETUP_REQUIRED',
      message: 'Owner must complete 2FA setup before accessing this route.'
    });
  }

  const valid = verifyTotpToken({
    secret: owner.twoFactorSecret,
    token: normalizedToken
  });

  if (!valid) {
    return res.status(403).json({
      success: false,
      code: 'OWNER_2FA_INVALID',
      message: 'Invalid two-factor code.'
    });
  }

  await User.updateOne(
    { _id: owner._id },
    { $set: { twoFactorLastVerifiedAt: new Date() } }
  );

  next();
};

exports.allowOwnerOrSelf = (idParam = 'id') => {
  return (req, res, next) => {
    if (systemSessionAuthorized(req.user, req.auth)) {
      return next();
    }

    if (String(req.user._id) === String(req.params[idParam])) {
      return next();
    }

    return res.status(403).json({
      success: false,
      message: 'You do not have permission to perform this action.'
    });
  };
};

exports.requireAccountAccess = async (req, res, next) => {
  try {
    if (!req.user?.accountId) {
      return res.status(403).json({
        success: false,
        message: 'No account has been selected.'
      });
    }

    const access = await getAccountAccess(req.user, req.user.accountId);
    if (!access) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to access this account.'
      });
    }

    if (needsAccountTwoFactor(access.account, access.role)
      && (!req.user.twoFactorEnabled || !req.auth.twoFactorVerified)) {
      return res.status(403).json({
        success: false,
        code: 'OWNER_2FA_SESSION_REQUIRED',
        message: 'Sign in with 2FA to access this account as an Owner or Administrator.'
      });
    }

    req.currentAccount = access.account;
    req.accountRole = access.role;
    next();
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Failed to verify account access.'
    });
  }
};
