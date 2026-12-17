const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Account = require('../models/Account');
const AccountMembership = require('../models/AccountMembership');
const {
  getAccountAccess, getCanonicalAccountRole, isLegacyOwner, isSystemAdmin, needsAccountTwoFactor,
  sameId, systemSessionAuthorized
} = require('../services/accountAuthorizationService');
const { validatePassword } = require('../utils/passwordPolicy');
const { logSecurityEvent } = require('../services/securityAuditService');
const { revokeAllUserSessions } = require('../services/authSessionService');
const { verifyActorTwoFactor } = require('../services/twoFactorService');

const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');
const normalizeRole = (role) => {
  if (role === 'owner' || role === 'admin') return 'owner';
  return 'editor';
};

const toSafeUser = (user) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  role: normalizeRole(user.role),
  systemRole: isSystemAdmin(user) ? 'platform_admin' : null,
  twoFactorEnabled: Boolean(user.twoFactorEnabled),
  twoFactorSetupRequired: normalizeRole(user.role) === 'owner' && !user.twoFactorEnabled,
  status: user.isActive === false ? 'disabled' : 'active',
  isActive: user.isActive !== false,
  accounts: Array.isArray(user.accounts)
    ? user.accounts.map((account) => ({
        id: account._id || account.id || account,
        name: account.name
      }))
    : [],
  createdAt: user.createdAt,
  updatedAt: user.updatedAt
});

const ensureEditorRole = (user) => normalizeRole(user.role) === 'editor' && !isSystemAdmin(user);
const sessionVersionFilter = (user) => user.tokenVersion || { $in: [0, null] };
const hasProtectedRecovery = async (user) => !ensureEditorRole(user) || Boolean(await Account.exists({ owner: user._id }));
// Transfer Ownership changes the incoming Owner's token version in the same transaction.
const recoveryWriteFilter = (user) => ({
  _id: user._id,
  role: { $nin: ['owner', 'admin'] },
  systemRole: { $ne: 'platform_admin' },
  tokenVersion: sessionVersionFilter(user)
});

async function getDirectoryRoles(req, users, canListAllUsers) {
  const access = await getAccountAccess(req.user, req.user.accountId);
  if (!access) return new Map();

  const { account, role } = access;
  if (needsAccountTwoFactor(account, role) && (!req.user.twoFactorEnabled || !req.auth?.twoFactorVerified)) {
    return new Map();
  }
  if (!canListAllUsers) return new Map([[String(req.user._id), role]]);

  if (account.membershipMode === 'canonical') {
    const members = await AccountMembership.find({ accountId: account._id, status: 'active' })
      .select('userId role').lean();
    return new Map(members.map(({ userId, role: memberRole }) => [
      String(userId), getCanonicalAccountRole(account, userId, memberRole)
    ]));
  }

  const legacyAccount = await Account.findOne({ _id: account._id, isActive: true, membershipMode: { $ne: 'canonical' } })
    .select('owner sharedUsers.user').lean();
  if (!legacyAccount) return new Map();

  const sharedUserIds = new Set((legacyAccount.sharedUsers || []).map(({ user }) => String(user)));
  return new Map(users.map((user) => {
    const userId = String(user._id);
    const role = isLegacyOwner(user)
      ? (sameId(legacyAccount.owner, user._id) ? 'owner' : null)
      : (sharedUserIds.has(userId) ? 'editor' : null);
    return [userId, role];
  }));
}

exports.getUsers = async (req, res) => {
  try {
    const canListAllUsers = systemSessionAuthorized(req.user, req.auth);
    const filter = canListAllUsers ? {} : { _id: req.user._id };
    const users = await User.find(filter)
      .sort({ createdAt: 1 })
      .select('-password -resetPasswordToken -resetPasswordExpire')
      .populate('accounts', '_id name');
    const [roles, ownerIds] = await Promise.all([
      getDirectoryRoles(req, users, canListAllUsers),
      canListAllUsers ? Account.distinct('owner', { owner: { $in: users.map(({ _id }) => _id) } }) : []
    ]);
    const accountOwners = new Set(ownerIds.map(String));

    res.json({
      success: true,
      users: users.map((user) => ({
        ...toSafeUser(user),
        effectiveRole: user.isActive === false ? null : (roles.get(String(user._id)) ?? null),
        canResetPassword: canListAllUsers && ensureEditorRole(user)
          && !sameId(user._id, req.user._id) && !accountOwners.has(String(user._id))
      }))
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch users'
    });
  }
};

exports.createUser = async (req, res) => {
  try {
    const { name, email, password, passwordConfirm } = req.body;
    const normalizedEmail = normalizeEmail(email);

    if (!name || !normalizedEmail || !password || !passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Please provide name, email, password, and password confirmation'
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

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: 'Email is already in use.'
      });
    }

    const user = await User.create({
      name,
      email: normalizedEmail,
      password,
      role: 'editor',
      isActive: true
    });

    const withAccounts = await User.findById(user._id).populate('accounts', '_id name');

    res.status(201).json({
      success: true,
      message: 'User created successfully.',
      user: toSafeUser(withAccounts)
    });
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.email) {
      return res.status(400).json({
        success: false,
        message: 'Email is already in use.'
      });
    }

    res.status(500).json({
      success: false,
      message: 'Failed to create user'
    });
  }
};

exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id)
      .select('-password -resetPasswordToken -resetPasswordExpire')
      .populate('accounts', '_id name');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    res.json({
      success: true,
      user: toSafeUser(user)
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch profile'
    });
  }
};

exports.updateMe = async (req, res) => {
  try {
    if (req.body.role !== undefined) {
      return res.status(400).json({
        success: false,
        message: 'Owner role cannot be changed.'
      });
    }

    const updatePayload = {};

    if (typeof req.body.name === 'string') {
      updatePayload.name = req.body.name.trim();
    }

    if (req.body.email !== undefined) {
      const normalizedEmail = normalizeEmail(req.body.email);
      if (!normalizedEmail) {
        return res.status(400).json({
          success: false,
          message: 'Email is required'
        });
      }

      const existing = await User.findOne({
        email: normalizedEmail,
        _id: { $ne: req.user.id }
      });
      if (existing) {
        return res.status(400).json({
          success: false,
          message: 'Email is already in use.'
        });
      }

      updatePayload.email = normalizedEmail;
    }

    const user = await User.findByIdAndUpdate(req.user.id, updatePayload, {
      new: true,
      runValidators: true
    })
      .select('-password -resetPasswordToken -resetPasswordExpire')
      .populate('accounts', '_id name');

    res.json({
      success: true,
      message: 'User updated successfully.',
      user: toSafeUser(user)
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to update profile'
    });
  }
};

exports.updateMyPassword = async (req, res) => {
  try {
    const { currentPassword, newPassword, passwordConfirm } = req.body;
    if (!currentPassword || !newPassword || !passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Please provide current password, new password, and password confirmation'
      });
    }

    if (newPassword !== passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match'
      });
    }

    const passwordPolicy = validatePassword(newPassword);
    if (!passwordPolicy.valid) {
      return res.status(400).json({
        success: false,
        message: passwordPolicy.message
      });
    }

    const user = await User.findById(req.user.id).select('+password');
    const isMatch = await user.matchPassword(currentPassword);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Current password is incorrect'
      });
    }

    user.password = newPassword;
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpire = undefined;
    await user.save();
    await revokeAllUserSessions(user._id);
    logSecurityEvent('password_changed_by_user', { userId: user._id });

    res.json({
      success: true,
      message: 'Password updated successfully. Please log in again.',
      sessionInvalidated: true
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to update password'
    });
  }
};

exports.updateUser = async (req, res) => {
  try {
    const targetUser = await User.findById(req.params.id);
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const requesterIsOwner = systemSessionAuthorized(req.user, req.auth);
    const isSelf = String(targetUser._id) === String(req.user.id);

    if (!requesterIsOwner && !isSelf) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to perform this action.'
      });
    }

    if (!requesterIsOwner && req.body.role !== undefined) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to perform this action.'
      });
    }

    if (req.body.role !== undefined) {
      return res.status(400).json({
        success: false,
        message: 'Owner role cannot be changed.'
      });
    }

    const updatePayload = {};
    let targetFilter = { _id: targetUser._id };
    if (typeof req.body.name === 'string') {
      updatePayload.name = req.body.name.trim();
    }

    if (req.body.email !== undefined) {
      const normalizedEmail = normalizeEmail(req.body.email);
      if (!normalizedEmail) {
        return res.status(400).json({
          success: false,
          message: 'Email is required'
        });
      }

      if (normalizedEmail !== targetUser.email) {
        if (!isSelf) {
          if (await hasProtectedRecovery(targetUser)) {
            return res.status(403).json({
              success: false,
              code: 'USER_RECOVERY_PROTECTED',
              message: 'Only the Owner can change their recovery email.'
            });
          }
          targetFilter = { ...recoveryWriteFilter(targetUser), email: targetUser.email };
        }

        const existing = await User.exists({
          email: normalizedEmail,
          _id: { $ne: targetUser._id }
        });
        if (existing) {
          return res.status(400).json({
            success: false,
            message: 'Email is already in use.'
          });
        }
        updatePayload.email = normalizedEmail;
      }
    }

    if (!isSelf && updatePayload.email) {
      await verifyActorTwoFactor({ actor: req.user, token: req.body.twoFactorToken ?? req.get('x-2fa-token') });
    }

    const updated = await User.findOneAndUpdate(targetFilter, updatePayload, {
      new: true,
      runValidators: true
    })
      .select('-password -resetPasswordToken -resetPasswordExpire')
      .populate('accounts', '_id name');

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: 'This user changed. Reload the directory and try again.'
      });
    }

    res.json({
      success: true,
      message: 'User updated successfully.',
      user: toSafeUser(updated)
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      success: false,
      code: error.statusCode ? error.code : undefined,
      message: error.message || 'Failed to update user'
    });
  }
};

exports.updateUserPassword = async (req, res) => {
  try {
    const { newPassword, passwordConfirm } = req.body;
    if (!newPassword || !passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Please provide new password and password confirmation'
      });
    }

    if (newPassword !== passwordConfirm) {
      return res.status(400).json({
        success: false,
        message: 'Passwords do not match'
      });
    }

    const passwordPolicy = validatePassword(newPassword);
    if (!passwordPolicy.valid) {
      return res.status(400).json({
        success: false,
        message: passwordPolicy.message
      });
    }

    const targetUser = await User.findById(req.params.id).select('role systemRole tokenVersion');
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    if (await hasProtectedRecovery(targetUser)) {
      return res.status(403).json({
        success: false,
        code: 'USER_RECOVERY_PROTECTED',
        message: 'Only the Owner can reset their own password.'
      });
    }

    const password = await bcrypt.hash(newPassword, 10);
    const updated = await User.updateOne(recoveryWriteFilter(targetUser), {
      $set: { password, tokenVersion: Number(targetUser.tokenVersion || 0) + 1 },
      $unset: { resetPasswordToken: '', resetPasswordExpire: '' }
    });
    if (!updated.matchedCount) {
      return res.status(409).json({
        success: false,
        message: 'This user changed. Reload the directory and try again.'
      });
    }
    await revokeAllUserSessions(targetUser._id);
    logSecurityEvent('password_changed_by_owner', {
      userId: targetUser._id
    });

    res.json({
      success: true,
      message: 'Password updated successfully.'
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to update password'
    });
  }
};

exports.updateUserStatus = async (req, res) => {
  try {
    const { status, isActive } = req.body;
    const targetUser = await User.findById(req.params.id);
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const nextStatus = status || (isActive === false ? 'disabled' : 'active');
    const nextActive = nextStatus === 'active';

    if (!ensureEditorRole(targetUser)) {
      return res.status(400).json({
        success: false,
        message: 'Owner account cannot be disabled.'
      });
    }

    if (targetUser.isActive !== nextActive) {
      if (!nextActive) {
        const ownedAccount = await Account.exists({ owner: targetUser._id });
        const ownerMembership = await AccountMembership.exists({
          userId: targetUser._id, role: 'owner', status: { $in: ['active', 'pending'] }
        });
        if (ownedAccount || ownerMembership) {
          return res.status(409).json({
            success: false, code: 'USER_OWNS_ACCOUNT',
            message: 'Resolve account ownership before disabling this user.'
          });
        }
      }
      const update = await User.updateOne({
        _id: targetUser._id, tokenVersion: sessionVersionFilter(targetUser)
      }, { $set: { isActive: nextActive }, $inc: { tokenVersion: 1 } });
      if (!update.matchedCount) {
        return res.status(409).json({ success: false, message: 'User access changed. Reload and try again.' });
      }
      await revokeAllUserSessions(targetUser._id);
    }

    const refreshed = await User.findById(targetUser._id)
      .select('-password -resetPasswordToken -resetPasswordExpire')
      .populate('accounts', '_id name');

    res.json({
      success: true,
      message: 'User updated successfully.',
      user: toSafeUser(refreshed)
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message || 'Failed to update user status'
    });
  }
};

exports.deleteUser = async (req, res) => {
  try {
    const targetUser = await User.findById(req.params.id);
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    if (!ensureEditorRole(targetUser)) {
      return res.status(400).json({
        success: false,
        message: 'Owner account cannot be deleted.'
      });
    }

    const linkedAccount = await Account.exists({
      $or: [{ owner: targetUser._id }, { 'sharedUsers.user': targetUser._id }]
    });

    const membership = await AccountMembership.exists({
      userId: targetUser._id, status: { $in: ['active', 'pending'] }
    });

    if (linkedAccount || membership) {
      return res.status(409).json({
        success: false,
        code: 'USER_HAS_ACCOUNT_ACCESS',
        message: 'This user owns or has access to an account. Resolve ownership or remove account access before deleting the user.'
      });
    }

    const deleted = await User.findOneAndDelete({
      _id: targetUser._id,
      role: { $nin: ['owner', 'admin'] },
      systemRole: { $ne: 'platform_admin' },
      tokenVersion: sessionVersionFilter(targetUser)
    });
    if (!deleted) {
      return res.status(409).json({
        success: false,
        message: 'This user changed or was already deleted. Refresh the list and try again.'
      });
    }

    res.json({
      success: true,
      message: 'User deleted successfully.'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to delete user'
    });
  }
};
