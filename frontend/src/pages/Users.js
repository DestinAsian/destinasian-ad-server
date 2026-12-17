import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Modal from '../components/Modal';
import OwnerTwoFactorDialog from '../components/OwnerTwoFactorDialog';
import { useAuth } from '../contexts/AuthContext';
import { userAPI } from '../services/api';
import { useToast } from '../contexts/ToastContext';
import { accountRoleLabels, isPlatformAdmin } from '../utils/accountPermissions';
import { getApiErrorMessage } from '../utils/apiError';
import '../styles/Users.css';

const emptyCreateForm = {
  name: '',
  email: '',
  password: '',
  passwordConfirm: ''
};

const userDateFormat = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit', month: 'short', year: 'numeric'
});
const userTimeFormat = new Intl.DateTimeFormat('en-US', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
});

function UserTimestamp({ value }) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  return (
    <time className="users-timestamp" dateTime={date.toISOString()}>
      <span>{userDateFormat.format(date)}</span>
      <span>{userTimeFormat.format(date)}</span>
    </time>
  );
}

function Users() {
  const { user, updateCurrentUser, logout } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [isCreateEditorOpen, setCreateEditorOpen] = useState(false);
  const { notifyError: setError, notifySuccess: setSuccessMessage } = useToast();

  const [createForm, setCreateForm] = useState(emptyCreateForm);
  const [profileForm, setProfileForm] = useState({ name: '', email: '' });
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: '',
    newPassword: '',
    passwordConfirm: ''
  });

  const [editingUserId, setEditingUserId] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', email: '' });
  const [resetPasswordUserId, setResetPasswordUserId] = useState(null);
  const [resetPasswordForm, setResetPasswordForm] = useState({ newPassword: '', passwordConfirm: '' });
  const [ownerVerification, setOwnerVerification] = useState(null);

  const canManageUsers = isPlatformAdmin(user);

  useEffect(() => {
    if (user) {
      setProfileForm({ name: user.name || '', email: user.email || '' });
    }
  }, [user]);

  const loadUsers = useCallback(async ({ silent = false } = {}) => {
    try {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      const response = await userAPI.getAll();
      setUsers(response.data?.users || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load users'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [setError]);

  useEffect(() => {
    if (canManageUsers) loadUsers();
  }, [canManageUsers, loadUsers]);

  const sortedUsers = useMemo(() => {
    return [...users].sort((a, b) => {
    const roleA = isPlatformAdmin(a) ? 0 : 1;
    const roleB = isPlatformAdmin(b) ? 0 : 1;
      if (roleA !== roleB) return roleA - roleB;
      const nameA = (a.name || '').toLowerCase();
      const nameB = (b.name || '').toLowerCase();
      if (nameA !== nameB) return nameA < nameB ? -1 : 1;
      return (a.email || '').localeCompare(b.email || '');
    });
  }, [users]);

  const showSuccess = (message) => {
    setSuccessMessage(message);
  };

  const handleCreateEditor = async (e) => {
    e.preventDefault();
    if (pendingAction) return;
    setError('');

    if (createForm.password !== createForm.passwordConfirm) {
      setError('Passwords do not match');
      return;
    }

    try {
      setPendingAction({ type: 'create', id: 'new' });
      await userAPI.create(createForm);
      showSuccess('User created successfully.');
      await loadUsers({ silent: true });
      setCreateForm(emptyCreateForm);
      setCreateEditorOpen(false);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create user'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    if (pendingAction) return;
    setError('');

    try {
      setPendingAction({ type: 'profile', id: user?.id });
      const response = await userAPI.updateMe(profileForm);
      if (response.data?.user) {
        updateCurrentUser({
          id: response.data.user.id,
          name: response.data.user.name,
          email: response.data.user.email,
          role: response.data.user.role
        });
      }
      showSuccess('User updated successfully.');
      if (canManageUsers) await loadUsers({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update profile'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleUpdateMyPassword = async (e) => {
    e.preventDefault();
    if (pendingAction) return;
    setError('');

    try {
      setPendingAction({ type: 'password', id: user?.id });
      await userAPI.updateMyPassword(passwordForm);
      setPasswordForm({
        currentPassword: '',
        newPassword: '',
        passwordConfirm: ''
      });
      showSuccess('Password updated successfully. Please log in again.');
      setTimeout(() => logout(), 1200);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update password'));
    } finally {
      setPendingAction(null);
    }
  };

  const beginEditUser = (targetUser) => {
    setEditingUserId(targetUser.id);
    setEditForm({
      name: targetUser.name || '',
      email: targetUser.email || ''
    });
  };

  const saveEditUser = async (target) => {
    if (pendingAction || ownerVerification) return;
    const action = { type: 'edit', id: target.id };
    const update = async (twoFactorToken) => {
      await userAPI.update(target.id, { ...editForm, twoFactorToken });
      setEditingUserId(null);
      showSuccess('User updated successfully.');
      await loadUsers({ silent: true });
    };

    if (target.id !== user?.id && editForm.email.trim().toLowerCase() !== target.email) {
      verifyOwnerAction({
        message: `Enter your authenticator code to change the recovery email for "${target.name}".`,
        confirmLabel: 'Verify & Save',
        failure: 'Failed to update the recovery email.'
      }, action, update);
      return;
    }

    setError('');
    setPendingAction(action);
    try {
      await update();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update user'));
    } finally {
      setPendingAction(null);
    }
  };

  const verifyOwnerAction = (options, pending, action) => {
    if (pendingAction || ownerVerification) return;
    setError('');
    setOwnerVerification({
      ...options,
      onVerify: async (twoFactorToken) => {
        setPendingAction(pending);
        try {
          await action(twoFactorToken);
        } finally {
          setPendingAction(null);
        }
      }
    });
  };

  const handleToggleStatus = (targetUser) => {
    const nextStatus = targetUser.isActive ? 'disabled' : 'active';
    const verb = targetUser.isActive ? 'Disable' : 'Activate';
    verifyOwnerAction({
      message: `Enter your authenticator code to ${verb.toLowerCase()} "${targetUser.name}".`,
      confirmLabel: `Verify & ${verb}`,
      failure: 'Failed to update user status.'
    }, { type: 'status', id: targetUser.id }, async (twoFactorToken) => {
      await userAPI.updateStatus(targetUser.id, { status: nextStatus, twoFactorToken });
      showSuccess('User updated successfully.');
      await loadUsers({ silent: true });
    });
  };

  const handleDeleteUser = (targetUser) => verifyOwnerAction({
    message: `The user "${targetUser.name}" will be permanently deleted. Enter your authenticator code to confirm.`,
    confirmLabel: 'Verify & Delete',
    failure: 'Failed to delete user.',
    danger: true
  }, { type: 'delete', id: targetUser.id }, async (twoFactorToken) => {
    await userAPI.delete(targetUser.id, { twoFactorToken });
    showSuccess('User deleted successfully.');
    await loadUsers({ silent: true });
  });

  const handleOwnerResetPassword = (targetUserId) => {
    const { newPassword, passwordConfirm } = resetPasswordForm;
    if (newPassword.length < 12 || newPassword.length > 128 || newPassword !== passwordConfirm) {
      setError('Enter matching passwords between 12 and 128 characters.');
      return;
    }
    verifyOwnerAction({
      message: 'Enter your authenticator code to reset this editor’s password.',
      confirmLabel: 'Verify & Reset',
      failure: 'Failed to update password.'
    }, { type: 'reset-password', id: targetUserId }, async (twoFactorToken) => {
      await userAPI.updatePassword(targetUserId, { ...resetPasswordForm, twoFactorToken });
      setResetPasswordUserId(null);
      setResetPasswordForm({ newPassword: '', passwordConfirm: '' });
      showSuccess('Password updated successfully.');
    });
  };

  const closeCreateEditor = () => {
    if (pendingAction) return;
    setCreateForm(emptyCreateForm);
    setCreateEditorOpen(false);
  };

  if (canManageUsers && loading) return <div className="loading">Loading users...</div>;

  return (
    <main className="users-page users-directory-page" aria-label="Users">
      <header className="users-header">
        <div className="users-header-row">
          <h2>Users</h2>
          {canManageUsers && (
            <div className="users-header-actions">
              <button
                type="button"
                className="btn btn-primary"
                aria-haspopup="dialog"
                disabled={Boolean(pendingAction)}
                onClick={() => setCreateEditorOpen(true)}
              >
                Add Editor
              </button>
            </div>
          )}
        </div>
        {canManageUsers && <p>Manage Addy logins here. Assign roles to an account from Manage Access in My Accounts.</p>}
        {refreshing && <span className="users-refresh-status">Refreshing…</span>}
      </header>

      {canManageUsers && <section className="users-card" aria-labelledby="user-directory-title">
        <h3 id="user-directory-title">User Directory</h3>
        <div className="users-table-wrap">
          <table className="users-table" role="table" aria-labelledby="user-directory-title">
            <thead>
              <tr role="row">
                <th role="columnheader" scope="col">User</th>
                <th role="columnheader" scope="col">Role</th>
                <th role="columnheader" scope="col">Status</th>
                <th role="columnheader" scope="col">Created</th>
                <th role="columnheader" scope="col">Updated</th>
                <th role="columnheader" scope="col" className="users-actions-heading">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedUsers.length === 0 && (
                <tr role="row">
                  <td role="cell" colSpan={6} className="users-empty">No users found.</td>
                </tr>
              )}
              {sortedUsers.map((row) => {
                const isRowPlatformAdmin = isPlatformAdmin(row);
                const canEditRow = !isRowPlatformAdmin && row.role !== 'owner' && row.id !== user.id;
                const canManageRecovery = canEditRow && row.canResetPassword === true;
                const isRowEditing = editingUserId === row.id;
                return (
                  <tr key={row.id} role="row">
                    <td role="cell" data-label="User">
                      <div className="users-identity">
                        {isRowEditing ? (
                          <>
                            <input
                              type="text"
                              aria-label="Name"
                              value={editForm.name}
                              onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
                            />
                            <input
                              type="email"
                              aria-label="Email"
                              value={editForm.email}
                              readOnly={!canManageRecovery}
                              onChange={(e) => setEditForm((prev) => ({ ...prev, email: e.target.value }))}
                            />
                          </>
                        ) : (
                          <>
                            {row.name && <span className="users-name">{row.name}</span>}
                            <span className="users-email">{row.email}</span>
                          </>
                        )}
                      </div>
                    </td>
                    <td role="cell" data-label="Role">
                      {row.effectiveRole ? (
                        <span className={`role-pill role-${row.effectiveRole}`}>
                          {accountRoleLabels[row.effectiveRole]}
                        </span>
                      ) : '—'}
                    </td>
                    <td role="cell" data-label="Status">
                      <span className={`status-pill ${row.isActive ? 'active' : 'disabled'}`}>
                        {row.isActive ? 'active' : 'disabled'}
                      </span>
                    </td>
                    <td role="cell" data-label="Created"><UserTimestamp value={row.createdAt} /></td>
                    <td role="cell" data-label="Updated"><UserTimestamp value={row.updatedAt} /></td>
                    {canManageUsers && (
                      <td role="cell" data-label="Actions">
                        {canEditRow && (
                          <div className="users-actions">
                            {isRowEditing ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  onClick={() => saveEditUser(row)}
                                  disabled={Boolean(pendingAction)}
                                >
                                  {pendingAction?.type === 'edit' && pendingAction.id === row.id
                                    ? 'Saving…'
                                    : 'Save'}
                                </button>
                                <button type="button" className="btn btn-secondary" onClick={() => setEditingUserId(null)}>
                                  Cancel
                                </button>
                              </>
                            ) : (
                              <>
                                <button type="button" className="btn btn-secondary" onClick={() => beginEditUser(row)} disabled={Boolean(pendingAction)}>
                                  Edit
                                </button>
                                {canManageRecovery && (
                                  <button type="button" className="btn btn-secondary" onClick={() => setResetPasswordUserId(row.id)} disabled={Boolean(pendingAction)}>
                                    Reset Password
                                  </button>
                                )}
                                <button type="button" className="btn btn-secondary" onClick={() => handleToggleStatus(row)} disabled={Boolean(pendingAction)}>
                                  {pendingAction?.type === 'status' && pendingAction.id === row.id
                                    ? 'Updating…'
                                    : (row.isActive ? 'Disable' : 'Activate')}
                                </button>
                                <button type="button" className="btn btn-danger" onClick={() => handleDeleteUser(row)} disabled={Boolean(pendingAction)}>
                                  {pendingAction?.type === 'delete' && pendingAction.id === row.id
                                    ? 'Deleting…'
                                    : 'Delete'}
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {resetPasswordUserId && (
          <div className="users-reset-box">
            <h4>Reset Editor Password</h4>
            <div className="users-form-grid">
              <label className="users-field">
                <span>New password</span>
                <input
                  type="password"
                  value={resetPasswordForm.newPassword}
                  onChange={(e) => setResetPasswordForm((prev) => ({ ...prev, newPassword: e.target.value }))}
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
              <label className="users-field">
                <span>Confirm password</span>
                <input
                  type="password"
                  value={resetPasswordForm.passwordConfirm}
                  onChange={(e) => setResetPasswordForm((prev) => ({ ...prev, passwordConfirm: e.target.value }))}
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => handleOwnerResetPassword(resetPasswordUserId)}
                disabled={Boolean(pendingAction)}
              >
                {pendingAction?.type === 'reset-password'
                  ? 'Updating…'
                  : 'Update Password'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setResetPasswordUserId(null);
                  setResetPasswordForm({ newPassword: '', passwordConfirm: '' });
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>}

      <section className="users-card">
        <h3>My Profile</h3>
        <form className="users-form-grid" onSubmit={handleUpdateProfile}>
          <label className="users-field">
            <span>Name</span>
            <input
              type="text"
              value={profileForm.name}
              onChange={(e) => setProfileForm((prev) => ({ ...prev, name: e.target.value }))}
              required
            />
          </label>
          <label className="users-field">
            <span>Email</span>
            <input
              type="email"
              value={profileForm.email}
              onChange={(e) => setProfileForm((prev) => ({ ...prev, email: e.target.value }))}
              required
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={Boolean(pendingAction)}>
            {pendingAction?.type === 'profile' ? 'Updating…' : 'Update Profile'}
          </button>
        </form>

        <form className="users-form-grid password-grid" onSubmit={handleUpdateMyPassword}>
          <label className="users-field">
            <span>Current password</span>
            <input
              type="password"
              value={passwordForm.currentPassword}
              onChange={(e) => setPasswordForm((prev) => ({ ...prev, currentPassword: e.target.value }))}
              required
              autoComplete="current-password"
            />
          </label>
          <label className="users-field">
            <span>New password</span>
            <input
              type="password"
              value={passwordForm.newPassword}
              onChange={(e) => setPasswordForm((prev) => ({ ...prev, newPassword: e.target.value }))}
              required
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
            />
          </label>
          <label className="users-field">
            <span>Confirm new password</span>
            <input
              type="password"
              value={passwordForm.passwordConfirm}
              onChange={(e) => setPasswordForm((prev) => ({ ...prev, passwordConfirm: e.target.value }))}
              required
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={Boolean(pendingAction)}>
            {pendingAction?.type === 'password' ? 'Updating…' : 'Change Password'}
          </button>
        </form>
      </section>

      {canManageUsers && isCreateEditorOpen && (
        <Modal
          isOpen
          title="Add Editor"
          fullScreen={false}
          contentClassName="editor-panel-modal users-owner-modal"
          onClose={closeCreateEditor}
        >
          <form onSubmit={handleCreateEditor}>
            <fieldset className="users-form-grid" disabled={Boolean(pendingAction)}>
              <label className="users-field">
                <span>Name</span>
                <input
                  type="text"
                  value={createForm.name}
                  onChange={(e) => setCreateForm((prev) => ({ ...prev, name: e.target.value }))}
                  required
                />
              </label>
              <label className="users-field">
                <span>Email</span>
                <input
                  type="email"
                  value={createForm.email}
                  onChange={(e) => setCreateForm((prev) => ({ ...prev, email: e.target.value }))}
                  required
                  autoComplete="email"
                />
              </label>
              <label className="users-field">
                <span>Temporary password</span>
                <input
                  type="password"
                  value={createForm.password}
                  onChange={(e) => setCreateForm((prev) => ({ ...prev, password: e.target.value }))}
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
              <label className="users-field">
                <span>Confirm temporary password</span>
                <input
                  type="password"
                  value={createForm.passwordConfirm}
                  onChange={(e) => setCreateForm((prev) => ({ ...prev, passwordConfirm: e.target.value }))}
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                />
              </label>
            </fieldset>
            <div className="users-owner-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={Boolean(pendingAction)}
              >
                {pendingAction?.type === 'create' ? 'Creating…' : 'Create Editor'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={closeCreateEditor}
                disabled={Boolean(pendingAction)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
      {canManageUsers && ownerVerification && (
        <OwnerTwoFactorDialog request={ownerVerification} isOwner={user.role === 'owner'}
          onClose={() => setOwnerVerification(null)} />
      )}
    </main>
  );
}

export default Users;
