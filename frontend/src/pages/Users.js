import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Modal from '../components/Modal';
import { useAuth } from '../contexts/AuthContext';
import { userAPI } from '../services/api';
import { useToast } from '../contexts/ToastContext';
import { useConfirm } from '../contexts/ConfirmContext';
import { getApiErrorMessage } from '../utils/apiError';
import '../styles/Users.css';

const emptyCreateForm = {
  name: '',
  email: '',
  password: '',
  passwordConfirm: ''
};

const emptyTransferForm = {
  targetEmail: '',
  currentPassword: '',
  twoFactorToken: '',
  confirmationText: ''
};

function Users() {
  const { user, updateCurrentUser, logout } = useAuth();
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [ownerDialog, setOwnerDialog] = useState(null);
  const { notifyError: setError, notifySuccess: setSuccessMessage } = useToast();
  const confirmAction = useConfirm();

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
  const [ownerActionTwoFactorToken, setOwnerActionTwoFactorToken] = useState('');
  const [transferForm, setTransferForm] = useState(emptyTransferForm);

  const isOwner = user?.role === 'owner';
  const creatingEditor = ownerDialog === 'create';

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
    loadUsers();
  }, [loadUsers]);

  const sortedUsers = useMemo(() => {
    return [...users].sort((a, b) => {
      const roleA = a.role === 'owner' ? 0 : 1;
      const roleB = b.role === 'owner' ? 0 : 1;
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
      setOwnerDialog(null);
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
      await loadUsers({ silent: true });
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

  const saveEditUser = async (targetUserId) => {
    if (pendingAction) return;
    setError('');
    try {
      setPendingAction({ type: 'edit', id: targetUserId });
      await userAPI.update(targetUserId, editForm);
      setEditingUserId(null);
      showSuccess('User updated successfully.');
      await loadUsers({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update user'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleToggleStatus = async (targetUser) => {
    if (pendingAction) return;
    setError('');
    try {
      setPendingAction({ type: 'status', id: targetUser.id });
      const nextStatus = targetUser.isActive ? 'disabled' : 'active';
      await userAPI.updateStatus(targetUser.id, {
        status: nextStatus,
        twoFactorToken: ownerActionTwoFactorToken
      });
      showSuccess('User updated successfully.');
      await loadUsers({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update user status'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleDeleteUser = async (targetUser) => {
    const confirmed = await confirmAction({
      title: 'Delete user?',
      message: `The user "${targetUser.name}" will be permanently deleted.`,
      confirmLabel: 'Delete user',
      compactActions: true,
      danger: true
    });
    if (!confirmed) return;
    if (pendingAction) return;
    setError('');
    try {
      setPendingAction({ type: 'delete', id: targetUser.id });
      await userAPI.delete(targetUser.id, { twoFactorToken: ownerActionTwoFactorToken });
      showSuccess('User deleted successfully.');
      await loadUsers({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to delete user'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleOwnerResetPassword = async (targetUserId) => {
    if (pendingAction) return;
    setError('');
    try {
      setPendingAction({ type: 'reset-password', id: targetUserId });
      await userAPI.updatePassword(targetUserId, {
        ...resetPasswordForm,
        twoFactorToken: ownerActionTwoFactorToken
      });
      setResetPasswordUserId(null);
      setResetPasswordForm({ newPassword: '', passwordConfirm: '' });
      showSuccess('Password updated successfully.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update password'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleTransferOwnership = async (e) => {
    e.preventDefault();
    if (pendingAction) return;
    setError('');

    try {
      setPendingAction({ type: 'transfer', id: user?.id });
      await userAPI.reassignOwner(transferForm);
      showSuccess('Ownership transferred successfully. You will be logged out.');
      setTransferForm(emptyTransferForm);
      setOwnerDialog(null);
      setTimeout(() => logout(), 1500);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to transfer ownership'));
    } finally {
      setPendingAction(null);
    }
  };

  const closeOwnerDialog = () => {
    if (pendingAction) return;
    if (creatingEditor) setCreateForm(emptyCreateForm);
    else setTransferForm(emptyTransferForm);
    setOwnerDialog(null);
  };

  if (loading) return <div className="loading">Loading users...</div>;

  return (
    <main className="users-page users-directory-page" aria-label="Users">
      <header className="users-header">
        <div className="users-header-row">
          <h2>Users</h2>
          {isOwner && (
            <div className="users-header-actions">
              <button
                type="button"
                className="btn btn-primary"
                aria-haspopup="dialog"
                disabled={Boolean(pendingAction)}
                onClick={() => setOwnerDialog('create')}
              >
                Add Editor
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                aria-haspopup="dialog"
                disabled={Boolean(pendingAction)}
                onClick={() => setOwnerDialog('transfer')}
              >
                Transfer Ownership
              </button>
            </div>
          )}
        </div>
        <p>{isOwner ? 'Manage editor access and user permissions.' : 'View users and update your own profile.'}</p>
        {refreshing && <span className="users-refresh-status">Refreshing…</span>}
      </header>

      <section className="users-card">
        <h3>All Users</h3>
        {isOwner && (
          <div className="users-owner-action-token">
            <label htmlFor="users-owner-2fa">Owner 2FA code for sensitive actions:</label>
            <input
              id="users-owner-2fa"
              type="text"
              value={ownerActionTwoFactorToken}
              onChange={(e) => setOwnerActionTwoFactorToken(e.target.value)}
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder="6-digit code"
              autoComplete="one-time-code"
            />
          </div>
        )}
        <div className="users-table-wrap">
          <table className="users-table" role="table" aria-label="All Users">
            <thead>
              <tr role="row">
                <th role="columnheader" scope="col">User</th>
                <th role="columnheader" scope="col">Role</th>
                <th role="columnheader" scope="col">Status</th>
                <th role="columnheader" scope="col">Created</th>
                <th role="columnheader" scope="col">Updated</th>
                {isOwner && <th role="columnheader" scope="col" className="users-actions-heading">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {sortedUsers.length === 0 && (
                <tr role="row">
                  <td role="cell" colSpan={isOwner ? 6 : 5} className="users-empty">No users found.</td>
                </tr>
              )}
              {sortedUsers.map((row) => {
                const isRowOwner = row.role === 'owner';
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
                    <td role="cell" data-label="Role"><span className={`role-pill role-${row.role}`}>{row.role}</span></td>
                    <td role="cell" data-label="Status">
                      <span className={`status-pill ${row.isActive ? 'active' : 'disabled'}`}>
                        {row.isActive ? 'active' : 'disabled'}
                      </span>
                    </td>
                    <td role="cell" data-label="Created">{row.createdAt ? new Date(row.createdAt).toLocaleString() : '-'}</td>
                    <td role="cell" data-label="Updated">{row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '-'}</td>
                    {isOwner && (
                      <td role="cell" data-label="Actions">
                        {!isRowOwner && (
                          <div className="users-actions">
                            {isRowEditing ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-primary"
                                  onClick={() => saveEditUser(row.id)}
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
                                <button type="button" className="btn btn-secondary" onClick={() => setResetPasswordUserId(row.id)} disabled={Boolean(pendingAction)}>
                                  Reset Password
                                </button>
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

        {isOwner && resetPasswordUserId && (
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
      </section>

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

      {isOwner && ownerDialog && (
        <Modal
          isOpen
          title={creatingEditor ? 'Add Editor' : 'Transfer Ownership'}
          fullScreen={false}
          contentClassName="editor-panel-modal users-owner-modal"
          onClose={closeOwnerDialog}
        >
          {!creatingEditor && (
            <p className="users-note">
              This will demote your account to editor and assign owner to an existing active editor account.
              The new owner will be required to complete 2FA setup if not already enabled.
            </p>
          )}
          <form onSubmit={creatingEditor ? handleCreateEditor : handleTransferOwnership}>
            <fieldset className="users-form-grid" disabled={Boolean(pendingAction)}>
              {creatingEditor ? (
                <>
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
                </>
              ) : (
                <>
                  <label className="users-field">
                    <span>Target editor email</span>
                    <input
                      type="email"
                      value={transferForm.targetEmail}
                      onChange={(e) => setTransferForm((prev) => ({ ...prev, targetEmail: e.target.value }))}
                      required
                      autoComplete="email"
                    />
                  </label>
                  <label className="users-field">
                    <span>Current owner password</span>
                    <input
                      type="password"
                      value={transferForm.currentPassword}
                      onChange={(e) => setTransferForm((prev) => ({ ...prev, currentPassword: e.target.value }))}
                      required
                      autoComplete="current-password"
                    />
                  </label>
                  <label className="users-field">
                    <span>Current owner 2FA code</span>
                    <input
                      type="text"
                      value={transferForm.twoFactorToken}
                      onChange={(e) => setTransferForm((prev) => ({ ...prev, twoFactorToken: e.target.value }))}
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      autoComplete="one-time-code"
                    />
                  </label>
                  <label className="users-field">
                    <span>Confirmation</span>
                    <input
                      type="text"
                      value={transferForm.confirmationText}
                      onChange={(e) => setTransferForm((prev) => ({ ...prev, confirmationText: e.target.value }))}
                      placeholder='Type "TRANSFER OWNERSHIP"'
                      required
                    />
                  </label>
                </>
              )}
            </fieldset>
            <div className="users-owner-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={Boolean(pendingAction)}
              >
                {creatingEditor
                  ? (pendingAction?.type === 'create' ? 'Creating…' : 'Create Editor')
                  : (pendingAction?.type === 'transfer' ? 'Transferring…' : 'Transfer Ownership')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={closeOwnerDialog}
                disabled={Boolean(pendingAction)}
              >
                Cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </main>
  );
}

export default Users;
