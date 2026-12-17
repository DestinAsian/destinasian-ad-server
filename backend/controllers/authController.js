const User = require('../models/User');
const Account = require('../models/Account');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { isObjectIdOrHexString } = require('mongoose');
const { JWT_SECRET } = require('../config/authSecurity');
const {
  ACCESS_COOKIE_NAME,
  ACCESS_TOKEN_EXPIRE,
  ACCESS_TOKEN_MAX_AGE_MS,
  REFRESH_COOKIE_NAME,
  setAccessCookie,
  setAuthCookies,
  issueCsrfCookie,
  clearAuthCookies
} = require('../config/authCookies');
const { validatePassword } = require('../utils/passwordPolicy');
const { listAccessibleAccounts, isSystemAdmin, needsAccountTwoFactor, sameId } = require('../services/accountAuthorizationService');
const { createCanonicalAccount } = require('../services/accountMembershipService');
const {
  consumeAuthRateLimit,
  clearAuthRateLimit,
  releaseAuthRateLimit,
  getRequestIp
} = require('../services/authRateLimitService');
const { sendPasswordResetEmail } = require('../services/passwordResetEmailService');
const { logSecurityEvent } = require('../services/securityAuditService');
const {
  createAuthSession,
  rotateAuthSession,
  getAuthSession,
  wasRefreshTokenRotated,
  updateAuthSessionAccount,
  replaceAuthSession,
  revokeAuthSession,
  revokeLogoutSessions,
  revokeAllUserSessions
} = require('../services/authSessionService');
const {
  generateTwoFactorSecret,
  getTotpStep,
  buildQrCodeDataUrl,
  normalizeTotpToken
} = require('../utils/twoFactor');
const { consumeTwoFactorToken } = require('../services/twoFactorService');

const OWNER_SETUP_EXPIRE = process.env.OWNER_SETUP_TOKEN_EXPIRE || '1h';
const TWO_FACTOR_CHALLENGE_EXPIRE = process.env.TWO_FACTOR_CHALLENGE_EXPIRE || '10m';
const PASSWORD_RESET_EXPIRE_MINUTES = Number(process.env.PASSWORD_RESET_EXPIRE_MINUTES || 10);

const parsePositiveInteger = (value, fallback) => {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const AUTH_RATE_LIMITS = {
  login: {
    limit: parsePositiveInteger(process.env.LOGIN_RATE_LIMIT_MAX, 10),
    windowMs: parsePositiveInteger(process.env.LOGIN_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000)
  },
  twoFactor: {
    limit: parsePositiveInteger(process.env.MAX_2FA_ATTEMPTS, 5),
    windowMs: parsePositiveInteger(process.env.TWO_FACTOR_LOCK_WINDOW_MS, 5 * 60 * 1000)
  },
  forgotPassword: {
    limit: parsePositiveInteger(process.env.FORGOT_PASSWORD_RATE_LIMIT_MAX, 5),
    windowMs: parsePositiveInteger(process.env.FORGOT_PASSWORD_RATE_LIMIT_WINDOW_MS, 60 * 60 * 1000)
  },
  resetPassword: {
    limit: parsePositiveInteger(process.env.RESET_PASSWORD_RATE_LIMIT_MAX, 10),
    windowMs: parsePositiveInteger(process.env.RESET_PASSWORD_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000)
  }
};

const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');
const ownerRoleQuery = { role: { $in: ['owner', 'admin'] } };
const normalizeRole = (role) => {
  if (role === 'owner' || role === 'admin') return 'owner';
  return 'editor';
};


const toSafeUser = (user) => {
  const role = normalizeRole(user.role);
  const twoFactorEnabled = Boolean(user.twoFactorEnabled);
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role,
    systemRole: isSystemAdmin(user) ? 'platform_admin' : null,
    twoFactorEnabled,
    twoFactorSetupRequired: isSystemAdmin(user) && !twoFactorEnabled
  };
};

const signAuthToken = (id, accountId, tokenVersion, extraPayload, expiresIn) => {
  return jwt.sign(
    { id, accountId, tokenVersion: Number(tokenVersion || 0), ...extraPayload },
    JWT_SECRET,
    { expiresIn }
  );
};

const buildAccessCookie = ({ user, accountId, sessionId, setupOnly, twoFactorVerified }) => ({
  accessToken: signAuthToken(
    user._id,
    accountId,
    user.tokenVersion,
    { sessionId, setupOnly, twoFactorVerified },
    setupOnly ? OWNER_SETUP_EXPIRE : ACCESS_TOKEN_EXPIRE
  ),
  accessMaxAgeMs: setupOnly ? 60 * 60 * 1000 : ACCESS_TOKEN_MAX_AGE_MS
});

const generateTwoFactorChallengeToken = (id, accountId, tokenVersion) => {
  return signAuthToken(
    id,
    accountId,
    tokenVersion,
    { purpose: '2fa_challenge' },
    TWO_FACTOR_CHALLENGE_EXPIRE
  );
};

const getEmailHash = (email) => crypto
  .createHash('sha256')
  .update(normalizeEmail(email))
  .digest('hex');

const ipRateLimitIdentifier = (req) => `ip:${getRequestIp(req)}`;

const reserveAuthAttempt = async ({ res, scope, identifiers, config }) => {
  const result = await consumeAuthRateLimit({ scope, identifiers, ...config });
  if (!result.blocked) return result.reservations;

  res.set('Retry-After', String(result.retryAfterSeconds));
  res.status(429).json({
    success: false,
    message: `Too many attempts. Try again in ${result.retryAfterSeconds} seconds.`
  });
  return null;
};

const enforceAuthRateLimit = async ({ req, res, scope, identifiers, config }) =>
  !(await reserveAuthAttempt({ res, scope, identifiers: [ipRateLimitIdentifier(req), ...identifiers], config }));

const formatAccountAccess = (account) => ({
  id: account._id || account.id,
  name: account.name,
  effectiveRole: account.effectiveRole,
  membershipMode: account.membershipMode || 'legacy'
});

// This tag is only for matching browser notifications to a session.
const getSessionTag = (sessionId) => crypto
  .createHmac('sha256', JWT_SECRET)
  .update(`auth-session:${sessionId}`)
  .digest('base64url');

const buildAuthResponse = ({ user, currentAccount, accounts, sessionId, extra = {} }) => ({
  success: true,
  ...(sessionId ? { sessionTag: getSessionTag(sessionId) } : {}),
  user: toSafeUser(user),
  currentAccount: currentAccount ? formatAccountAccess(currentAccount) : null,
  accounts: (accounts || []).map(formatAccountAccess),
  ...extra
});

const establishAuthSession = async ({ req, res, user, currentAccount, setupOnly = false, twoFactorVerified = false }) => {
  const accountId = currentAccount?._id || currentAccount?.id || null;
  const currentRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
  const sessionOptions = { userId: user._id, accountId, tokenVersion: user.tokenVersion, twoFactorVerified, req };
  const { session, refreshToken } = currentRefreshToken
    ? await replaceAuthSession({ ...sessionOptions, currentRefreshToken })
    : await createAuthSession(sessionOptions);

  setAuthCookies(res, {
    ...buildAccessCookie({ user, accountId, sessionId: session._id, setupOnly, twoFactorVerified }),
    refreshToken
  });
  issueCsrfCookie(req, res);
  return session._id;
};

const findAccount = (accounts, accountId) => accounts.find((account) => sameId(account._id, accountId));

// @desc    Get owner setup status
// @route   GET /api/auth/setup-status
// @access  Public
exports.getSetupStatus = async (req, res) => {
  try {
    const ownerExists = !!(await User.exists(ownerRoleQuery));
    res.status(200).json({ ownerExists });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to load setup status'
    });
  }
};

// @desc    Issue a readable CSRF token for cookie-authenticated requests
// @route   GET /api/auth/csrf-token
// @access  Public
exports.getCsrfToken = (req, res) => {
  const csrfToken = issueCsrfCookie(req, res);
  res.status(200).json({ success: true, csrfToken });
};

const sendRefreshConflict = (res) => res.status(409).json({
  success: false,
  code: 'SESSION_REFRESH_CONFLICT',
  message: 'Session changed during refresh. Check the current session before retrying.'
});

// @desc    Rotate refresh session and issue a short-lived access cookie
// @route   POST /api/auth/refresh
// @access  Refresh cookie
exports.refreshSession = async (req, res) => {
  const currentRefreshToken = req.cookies?.[REFRESH_COOKIE_NAME];
  // A failed refresh may be using cookies copied before another tab signed in or rotated them.
  // Only a successful rotation may set auth cookies here.
  if (!currentRefreshToken) {
    return res.status(401).json({ success: false, message: 'Session is not available.' });
  }

  try {
    const existingSession = await getAuthSession(currentRefreshToken);
    if (!existingSession) {
      if (await wasRefreshTokenRotated(currentRefreshToken)) return sendRefreshConflict(res);
      return res.status(401).json({ success: false, message: 'Session has expired.' });
    }

    const user = await User.findById(existingSession.user);
    if (!user || user.isActive === false
      || Number(user.tokenVersion || 0) !== Number(existingSession.tokenVersion || 0)) {
      await revokeAuthSession(currentRefreshToken);
      return res.status(401).json({ success: false, message: 'Session has expired.' });
    }

    const accessibleAccounts = await listAccessibleAccounts(user);
    const currentAccount = findAccount(accessibleAccounts, existingSession.account);
    if ((existingSession.account && !currentAccount)
      || (needsAccountTwoFactor(currentAccount, currentAccount?.effectiveRole)
        && (!user.twoFactorEnabled || !existingSession.twoFactorVerified))) {
      await revokeAuthSession(currentRefreshToken);
      return res.status(401).json({ success: false, message: 'Account access is no longer available.' });
    }

    const setupOnly = isSystemAdmin(user) && !user.twoFactorEnabled;
    const accountId = currentAccount?._id || null;
    const accessCookie = buildAccessCookie({
      user, accountId, sessionId: existingSession._id, setupOnly,
      twoFactorVerified: existingSession.twoFactorVerified === true
    });
    // Validate all DB-backed requirements before consuming the refresh token.
    // A temporary read failure must leave the original session usable.
    const rotated = await rotateAuthSession({ refreshToken: currentRefreshToken, accountId, req });
    if (!rotated) {
      return sendRefreshConflict(res);
    }
    setAuthCookies(res, { ...accessCookie, refreshToken: rotated.refreshToken });
    issueCsrfCookie(req, res);

    return res.status(200).json(buildAuthResponse({
      user,
      currentAccount,
      accounts: accessibleAccounts,
      sessionId: existingSession._id,
      extra: { twoFactorSetupRequired: setupOnly }
    }));
  } catch (error) {
    console.error('[Auth] Session refresh unavailable:', error.name);
    return res.status(503).json({ success: false, message: 'Session refresh is temporarily unavailable. Please retry.' });
  }
};

const getLogoutSessionIdentity = (req) => {
  const token = req.cookies?.[ACCESS_COOKIE_NAME] || req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return {};

  try {
    // An expired access token can identify a session for revocation only.
    const decoded = jwt.verify(token, JWT_SECRET, { ignoreExpiration: true });
    return decoded.purpose ? {} : { sessionId: decoded.sessionId, userId: decoded.id };
  } catch (error) {
    return {};
  }
};

// @desc    Revoke the current session and clear authentication cookies
// @route   POST /api/auth/logout
exports.logout = async (req, res) => {
  try {
    const sessionIds = await revokeLogoutSessions({
      ...getLogoutSessionIdentity(req),
      refreshToken: req.cookies?.[REFRESH_COOKIE_NAME]
    });
    clearAuthCookies(res);
    return res.status(200).json({
      success: true, message: 'Logged out successfully.', sessionTags: sessionIds.map(getSessionTag)
    });
  } catch (error) {
    console.error('[Auth] Session revocation unavailable:', error.name);
    return res.status(503).json({ success: false, message: 'Unable to sign out right now. Please try again.' });
  }
};

// @desc    Register user
// @route   POST /api/auth/register
// @access  Public
exports.register = async (req, res) => {
  let user;
  let account;
  try {
    const { name, email, password, passwordConfirm, accountName } = req.body;
    const normalizedEmail = normalizeEmail(email);

    if (!name || !email || !password || !passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields'
      });
    }

    if (password !== passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match'
      });
    }

    const passwordPolicy = validatePassword(password);
    if (!passwordPolicy.valid) {
      return res.status(400).json({
        success: false,
        message: passwordPolicy.message
      });
    }

    const ownerExists = !!(await User.exists(ownerRoleQuery));
    const totalUsers = await User.countDocuments();
    if (ownerExists || totalUsers > 0) {
      return res.status(403).json({
        success: false,
        message: 'Registration is closed. Please ask the owner to grant access.'
      });
    }

    const userExists = await User.findOne({ email: normalizedEmail });
    if (userExists) {
      return res.status(400).json({
        success: false,
        message: 'Email already in use'
      });
    }

    user = await User.create({
      name,
      email: normalizedEmail,
      password,
      role: 'owner',
      systemRole: 'platform_admin',
      twoFactorEnabled: false
    });

    account = await Account.create({
      name: accountName || `${name}'s Account`,
      owner: user._id,
      email: normalizedEmail
    });

    user.accounts.push(account._id);
    await user.save();

    const sessionId = await establishAuthSession({
      req,
      res,
      user,
      currentAccount: account,
      setupOnly: true
    });
    res.status(201).json(buildAuthResponse({
      user,
      currentAccount: account,
      accounts: [account],
      sessionId,
      extra: { twoFactorSetupRequired: true }
    }));
  } catch (error) {
    if (error.code === 11000) {
      if (error.keyPattern?.role) {
        return res.status(403).json({
          success: false,
          message: 'Owner account already exists. Registration is closed.'
        });
      }
      if (error.keyPattern?.email) {
        return res.status(400).json({
          success: false,
          message: 'Email already in use'
        });
      }
    }

    if (account?._id) {
      await Account.deleteOne({ _id: account._id }).catch(() => {});
    }
    if (user?._id) {
      await User.deleteOne({ _id: user._id }).catch(() => {});
    }

    res.status(500).json({
      success: false,
      message: error.message || 'Server error during registration'
    });
  }
};

// @desc    Login user
// @route   POST /api/auth/login
// @access  Public
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const normalizedEmail = normalizeEmail(email);
    const hasCredentials = Boolean(normalizedEmail && typeof password === 'string' && password.length);
    const identifiers = [ipRateLimitIdentifier(req)];
    if (hasCredentials) identifiers.push(`email:${normalizedEmail}`);

    const reservations = await reserveAuthAttempt({
      res, scope: 'login', identifiers, config: AUTH_RATE_LIMITS.login
    });
    if (!reservations) return;

    if (!hasCredentials) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email and password'
      });
    }

    const user = await User.findOne({ email: normalizedEmail })
      .select('+password +twoFactorSecret +twoFactorTempSecret');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials'
      });
    }

    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials'
      });
    }

    if (!user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Account is disabled'
      });
    }

    const accessibleAccounts = await listAccessibleAccounts(user);
    const currentAccount = accessibleAccounts[0] || null;
    await releaseAuthRateLimit(reservations);

    if (user.twoFactorEnabled) {
      const challengeToken = generateTwoFactorChallengeToken(user._id, currentAccount?._id || null, user.tokenVersion);
      return res.status(200).json(buildAuthResponse({
        user,
        currentAccount,
        accounts: accessibleAccounts,
        extra: { requiresTwoFactor: true, challengeToken }
      }));
    }

    if (isSystemAdmin(user)) {
      const sessionId = await establishAuthSession({ req, res, user, currentAccount, setupOnly: true });
      return res.status(200).json(buildAuthResponse({
        user,
        currentAccount,
        accounts: accessibleAccounts,
        sessionId,
        extra: { twoFactorSetupRequired: true }
      }));
    }

    const sessionId = await establishAuthSession({ req, res, user, currentAccount });
    res.status(200).json(buildAuthResponse({
      user,
      currentAccount,
      accounts: accessibleAccounts,
      sessionId
    }));
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Server error during login'
    });
  }
};

// @desc    Verify login 2FA challenge
// @route   POST /api/auth/2fa/verify-login
// @access  Public
exports.verifyTwoFactorLogin = async (req, res) => {
  try {
    const rateLimit = { res, scope: 'two-factor-login', config: AUTH_RATE_LIMITS.twoFactor };
    const ipReservations = await reserveAuthAttempt({ ...rateLimit, identifiers: [ipRateLimitIdentifier(req)] });
    if (!ipReservations) return;

    const { challengeToken, token } = req.body || {};
    const normalizedToken = normalizeTotpToken(token);
    if (typeof challengeToken !== 'string' || !challengeToken || !normalizedToken) {
      return res.status(400).json({
        success: false,
        message: 'Challenge token and valid 6-digit code are required'
      });
    }

    const decoded = jwt.verify(challengeToken, JWT_SECRET);
    if (decoded.purpose !== '2fa_challenge' || !isObjectIdOrHexString(decoded.id)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid two-factor challenge'
      });
    }

    // New challenges share the same budget once the signed user identity is verified.
    const userReservations = await reserveAuthAttempt({ ...rateLimit, identifiers: [`user:${decoded.id}`] });
    if (!userReservations) return;

    const user = await User.findById(decoded.id).select('+twoFactorSecret');
    if (!user || !user.isActive) {
      return res.status(401).json({
        success: false,
        message: 'Invalid user session'
      });
    }

    if (Number(decoded.tokenVersion || 0) !== Number(user.tokenVersion || 0)) {
      return res.status(401).json({
        success: false,
        message: 'Two-factor challenge has expired. Please log in again.'
      });
    }

    if (!user.twoFactorEnabled || !user.twoFactorSecret) {
      return res.status(403).json({
        success: false,
        message: 'Two-factor login is not available for this user.'
      });
    }

    const result = await consumeTwoFactorToken({
      user, token: normalizedToken, allowClockSkew: true
    });
    if (result !== 'verified') {
      return res.status(401).json({
        success: false,
        message: result === 'used'
          ? 'This code is no longer usable. Wait for a new authenticator code and try again.'
          : 'The authenticator code is incorrect or expired.'
      });
    }

    const accessibleAccounts = await listAccessibleAccounts(user);
    const currentAccount = findAccount(accessibleAccounts, decoded.accountId);
    if (decoded.accountId && !currentAccount) {
      return res.status(403).json({ success: false, message: 'Account access is no longer available.' });
    }

    await releaseAuthRateLimit([...ipReservations, ...userReservations]);
    const sessionId = await establishAuthSession({ req, res, user, currentAccount, twoFactorVerified: true });
    res.status(200).json(buildAuthResponse({
      user,
      currentAccount,
      accounts: accessibleAccounts,
      sessionId
    }));
  } catch (error) {
    if (['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(error.name)) {
      return res.status(401).json({ success: false, message: 'Invalid or expired two-factor challenge' });
    }
    console.error('[Auth] Two-factor login unavailable:', error.name);
    return res.status(503).json({ success: false, message: 'Two-factor login is temporarily unavailable. Please retry.' });
  }
};

// @desc    Get current logged in user
// @route   GET /api/auth/me
// @access  Private
exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const accessibleAccounts = await listAccessibleAccounts(user);
    const currentAccount = findAccount(accessibleAccounts, req.user.accountId);
    res.status(200).json(buildAuthResponse({
      user, currentAccount, accounts: accessibleAccounts, sessionId: req.auth.sessionId
    }));
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Server error'
    });
  }
};

// @desc    Get 2FA status for current user
// @route   GET /api/auth/2fa/status
// @access  Private
exports.getTwoFactorStatus = async (req, res) => {
  const required = isSystemAdmin(req.user);
  const enabled = Boolean(req.user.twoFactorEnabled);
  res.status(200).json({
    required,
    enabled,
    setupRequired: required && !enabled
  });
};

// @desc    Start owner 2FA setup
// @route   POST /api/auth/2fa/setup
// @access  Private (Owner only)
exports.setupTwoFactor = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('+twoFactorTempSecret +twoFactorSecret');
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const secret = generateTwoFactorSecret({ email: user.email });
    const setup = await User.updateOne({ _id: user._id, twoFactorEnabled: { $ne: true } }, {
      $set: { twoFactorTempSecret: secret.base32 }
    });
    if (!setup.matchedCount) {
      return res.status(409).json({ success: false, message: 'Two-factor authentication is already enabled.' });
    }

    const qrCodeDataUrl = await buildQrCodeDataUrl({ otpauthUrl: secret.otpauth_url });

    res.status(200).json({
      success: true,
      otpauthUrl: secret.otpauth_url,
      qrCodeDataUrl,
      manualEntryKey: secret.base32
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to initialize 2FA setup'
    });
  }
};

// @desc    Verify owner 2FA setup token and enable
// @route   POST /api/auth/2fa/verify-setup
// @access  Private (Owner only)
exports.verifyTwoFactorSetup = async (req, res) => {
  try {
    const normalizedToken = normalizeTotpToken(req.body?.token);
    if (!normalizedToken) {
      return res.status(400).json({
        success: false,
        message: 'A valid 6-digit token is required'
      });
    }

    const user = await User.findById(req.user.id)
      .select('+twoFactorTempSecret +twoFactorSecret');

    if (!user || !user.twoFactorTempSecret) {
      return res.status(400).json({
        success: false,
        message: 'Two-factor setup has not been initialized.'
      });
    }

    const setupIdentifier = `user:${user._id}`;
    if (await enforceAuthRateLimit({
      req,
      res,
      scope: 'two-factor-setup',
      identifiers: [setupIdentifier],
      config: AUTH_RATE_LIMITS.twoFactor
    })) return;

    const step = getTotpStep({ secret: user.twoFactorTempSecret, token: normalizedToken, allowClockSkew: true });
    if (step === null) {
      return res.status(400).json({
        success: false,
        message: 'Invalid two-factor code.'
      });
    }

    await clearAuthRateLimit({
      scope: 'two-factor-setup',
      identifiers: [`ip:${getRequestIp(req)}`, setupIdentifier]
    });
    const enabledUser = await User.findOneAndUpdate({
      _id: user._id, twoFactorEnabled: { $ne: true }, twoFactorTempSecret: user.twoFactorTempSecret,
      isActive: { $ne: false }
    }, {
      $set: {
        twoFactorSecret: user.twoFactorTempSecret, twoFactorEnabled: true,
        twoFactorConfirmedAt: new Date(), twoFactorLastVerifiedAt: new Date(), twoFactorLastUsedStep: step
      },
      $unset: { twoFactorTempSecret: 1 },
      $inc: { tokenVersion: 1 }
    }, { new: true });
    if (!enabledUser) {
      return res.status(409).json({ success: false, message: 'Two-factor setup changed. Restart the setup.' });
    }

    const accessibleAccounts = await listAccessibleAccounts(enabledUser);
    const currentAccount = findAccount(accessibleAccounts, req.user.accountId);
    await revokeAllUserSessions(enabledUser._id);
    const sessionId = await establishAuthSession({ req, res, user: enabledUser, currentAccount, twoFactorVerified: true });

    res.status(200).json(buildAuthResponse({
      user: enabledUser,
      currentAccount,
      accounts: accessibleAccounts,
      sessionId,
      extra: { message: 'Two-factor authentication enabled successfully.' }
    }));
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to verify two-factor setup'
    });
  }
};

// @desc    Select/Switch to different account
// @route   POST /api/auth/select-account
// @access  Private
exports.selectAccount = async (req, res) => {
  try {
    const { accountId } = req.body;
    if (!accountId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide accountId'
      });
    }

    const user = await User.findById(req.user.id);
    if (!user || user.isActive === false || Number(user.tokenVersion || 0) !== Number(req.user.tokenVersion || 0)) {
      return res.status(401).json({ success: false, message: 'Session has expired. Sign in again.' });
    }

    const accessibleAccounts = await listAccessibleAccounts(user);
    const account = findAccount(accessibleAccounts, accountId);
    if (!account) {
      return res.status(403).json({ success: false, message: 'Not authorized to access this account.' });
    }
    if (needsAccountTwoFactor(account, account.effectiveRole)
      && (!user.twoFactorEnabled || !req.auth.twoFactorVerified)) {
      return res.status(403).json({
        success: false, code: 'OWNER_2FA_SESSION_REQUIRED',
        message: 'Sign in with 2FA to access this account as an Owner or Administrator.'
      });
    }

    const sessionId = req.auth.sessionId;
    const updated = await updateAuthSessionAccount({
      sessionId, userId: user._id, tokenVersion: Number(user.tokenVersion || 0), accountId: account._id
    });
    if (!updated) {
      return res.status(401).json({ success: false, message: 'Session has expired. Sign in again.' });
    }

    const { accessToken, accessMaxAgeMs } = buildAccessCookie({
      user, accountId: account._id, sessionId,
      setupOnly: isSystemAdmin(user) && !user.twoFactorEnabled,
      twoFactorVerified: req.auth.twoFactorVerified
    });
    setAccessCookie(res, accessToken, accessMaxAgeMs);
    issueCsrfCookie(req, res);

    res.status(200).json(buildAuthResponse({
      user,
      currentAccount: account,
      accounts: accessibleAccounts,
      sessionId
    }));
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Server error'
    });
  }
};

// @desc    Create new account for user
// @route   POST /api/auth/create-account
// @access  Private
exports.createAccount = async (req, res) => {
  try {
    const name = typeof req.body.accountName === 'string' ? req.body.accountName.trim() : '';
    const account = await createCanonicalAccount({ name, actor: req.user, auth: req.auth });
    const accounts = await listAccessibleAccounts(req.user);
    res.status(201).json({
      success: true,
      account: { id: account._id, name: account.name, effectiveRole: 'owner' },
      accounts: accounts.map(formatAccountAccess)
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'Account name already exists.' });
    }
    res.status(error.statusCode || 500).json({
      success: false, code: error.statusCode ? error.code : undefined,
      message: error.statusCode ? error.message : 'Failed to create account.'
    });
  }
};

// @desc    Request password reset
// @route   POST /api/auth/forgot-password
// @access  Public
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    const normalizedEmail = normalizeEmail(email);

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email'
      });
    }

    if (await enforceAuthRateLimit({
      req,
      res,
      scope: 'forgot-password',
      identifiers: [`email:${normalizedEmail}`],
      config: AUTH_RATE_LIMITS.forgotPassword
    })) return;

    const genericResponse = {
      success: true,
      message: 'If the account exists, reset instructions have been sent.'
    };

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      return res.status(200).json(genericResponse);
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');

    user.resetPasswordToken = resetTokenHash;
    user.resetPasswordExpire = Date.now() + PASSWORD_RESET_EXPIRE_MINUTES * 60 * 1000;
    await user.save();

    try {
      await sendPasswordResetEmail({
        recipient: user.email,
        resetToken,
        expiresInMinutes: PASSWORD_RESET_EXPIRE_MINUTES
      });
      logSecurityEvent('password_reset_requested', {
        userId: user._id,
        emailHash: getEmailHash(user.email)
      });
    } catch (deliveryError) {
      await User.updateOne(
        { _id: user._id, resetPasswordToken: resetTokenHash },
        { $unset: { resetPasswordToken: '', resetPasswordExpire: '' } }
      );
      logSecurityEvent('password_reset_delivery_failed', {
        userId: user._id,
        emailHash: getEmailHash(user.email),
        reason: deliveryError.code || 'delivery_failed'
      }, 'warn');
    }

    return res.status(200).json(genericResponse);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Server error'
    });
  }
};

// @desc    Reset password with token
// @route   POST /api/auth/reset-password
// @access  Public
exports.resetPassword = async (req, res) => {
  try {
    const { token, password, passwordConfirm } = req.body;

    if (!token || !password || !passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Please provide token and passwords'
      });
    }

    const resetTokenHash = crypto.createHash('sha256').update(token).digest('hex');
    if (await enforceAuthRateLimit({
      req,
      res,
      scope: 'reset-password',
      identifiers: [`token:${resetTokenHash}`],
      config: AUTH_RATE_LIMITS.resetPassword
    })) return;

    if (password !== passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match'
      });
    }

    const passwordPolicy = validatePassword(password);
    if (!passwordPolicy.valid) {
      return res.status(400).json({
        success: false,
        message: passwordPolicy.message
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.findOneAndUpdate({
      resetPasswordToken: resetTokenHash,
      resetPasswordExpire: { $gt: Date.now() }
    }, {
      $set: { password: passwordHash },
      $unset: { resetPasswordToken: '', resetPasswordExpire: '' },
      $inc: { tokenVersion: 1 }
    }, {
      new: true
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired reset token'
      });
    }

    await clearAuthRateLimit({
      scope: 'reset-password',
      identifiers: [`ip:${getRequestIp(req)}`, `token:${resetTokenHash}`]
    });
    await revokeAllUserSessions(user._id);
    logSecurityEvent('password_reset_succeeded', { userId: user._id });

    res.status(200).json({
      success: true,
      message: 'Password reset successful'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || 'Server error'
    });
  }
};
