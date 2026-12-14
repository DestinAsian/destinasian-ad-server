import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import Modal from '../components/Modal';
import AccountOwnersDialog from '../components/AccountOwnersDialog';
import TwoFactorSetup from './TwoFactorSetup';
import { accountAPI, userAPI } from '../services/api';
import { useToast } from '../contexts/ToastContext';
import { useConfirm } from '../contexts/ConfirmContext';
import { getApiErrorMessage } from '../utils/apiError';
import { sortSelectedFirst } from '../utils/listOrdering';
import '../styles/Users.css';
import '../styles/AccountManagement.css';

function AccountManagement() {
  const { user, currentAccount, updateAvailableAccounts, selectAccount, logout } = useAuth();
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const { notifyError: setError, notifySuccess: setSuccessMessage } = useToast();
  const confirmAction = useConfirm();

  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState('');

  const [newAccountName, setNewAccountName] = useState('');
  const [creatingAccount, setCreatingAccount] = useState(false);
  const [ownersAccount, setOwnersAccount] = useState(null);
  const [showTwoFactorSetup, setShowTwoFactorSetup] = useState(false);

  const [shareModalAccount, setShareModalAccount] = useState(null);
  const [availableShareUsers, setAvailableShareUsers] = useState([]);
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [loadingShareUsers, setLoadingShareUsers] = useState(false);
  const [sharingSubmitting, setSharingSubmitting] = useState(false);

  const isOwner = user?.role === 'owner';
  const canCreateAccount = user?.systemRole === undefined ? isOwner : user.systemRole === 'platform_admin';
  const selectedShareUserIdSet = useMemo(
    () => new Set(selectedUserIds.map(String)),
    [selectedUserIds]
  );
  const orderedShareUsers = useMemo(
    () => sortSelectedFirst(
      availableShareUsers,
      (candidate) => selectedShareUserIdSet.has(String(candidate?.id || '')),
      (candidate) => candidate?.name || candidate?.email || ''
    ),
    [availableShareUsers, selectedShareUserIdSet]
  );

  const sortedAccounts = useMemo(() => {
    return [...accounts].sort((a, b) => {
      const nameA = (a.name || '').toLowerCase();
      const nameB = (b.name || '').toLowerCase();
      if (nameA !== nameB) return nameA < nameB ? -1 : 1;
      return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
    });
  }, [accounts]);

  const fetchAccounts = useCallback(async ({ silent = false } = {}) => {
    try {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      const response = await accountAPI.getAll();
      const rows = Array.isArray(response.data?.accounts)
        ? response.data.accounts
        : (Array.isArray(response.data) ? response.data : []);
      setAccounts(rows);
      updateAvailableAccounts(rows.map(({ _id, name, membershipMode, effectiveRole }) =>
        ({ id: _id, name, membershipMode, effectiveRole })));
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load accounts'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [setError, updateAvailableAccounts]);

  useEffect(() => {
    fetchAccounts();
  }, [fetchAccounts]);

  useEffect(() => {
    if (ownersAccount && ownersAccount._id !== currentAccount?.id) setOwnersAccount(null);
  }, [ownersAccount, currentAccount?.id]);

  const openOwners = async (account) => {
    if (pendingAction) return;
    if (account._id !== currentAccount?.id) {
      setPendingAction({ type: 'owners', id: account._id });
      try {
        const result = await selectAccount(account._id);
        if (!result.success) {
          setError(result.error || 'Unable to select this account.');
          return;
        }
      } finally {
        setPendingAction(null);
      }
    }
    setOwnersAccount(account);
  };

  const showSuccess = (message) => {
    setSuccessMessage(message);
  };

  const handleStartEdit = (account) => {
    setEditingId(account._id);
    setEditName(account.name || '');
  };

  const handleSaveEdit = async (accountId) => {
    if (!editName.trim()) {
      setError('Account name is required');
      return;
    }

    try {
      if (pendingAction) return;
      setPendingAction({ type: 'edit', id: accountId });
      await accountAPI.update(accountId, { name: editName.trim() });
      setEditingId(null);
      showSuccess('Account updated successfully');
      await fetchAccounts({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update account'));
    } finally {
      setPendingAction(null);
    }
  };

  const handleCreateAccount = async (e) => {
    e.preventDefault();
    if (!newAccountName.trim()) {
      setError('Account name is required');
      return;
    }

    try {
      setCreatingAccount(true);
      await accountAPI.create({ name: newAccountName.trim() });
      setNewAccountName('');
      showSuccess('Account created successfully');
      await fetchAccounts({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create account'));
    } finally {
      setCreatingAccount(false);
    }
  };

  const handleDeleteAccount = async (account) => {
    const confirmed = await confirmAction({
      title: 'Delete account?',
      message: `The account "${account.name}" will be permanently deleted.`,
      confirmLabel: 'Delete account',
      footerAction: true,
      compactActions: true,
      danger: true,
    });
    if (!confirmed) return;

    try {
      if (pendingAction) return;
      setPendingAction({ type: 'delete', id: account._id });
      await accountAPI.delete(account._id);
      showSuccess('Account deleted successfully');
      await fetchAccounts({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to delete account'));
    } finally {
      setPendingAction(null);
    }
  };

  const openShareModal = async (account) => {
    if (!isOwner) return;
    setShareModalAccount(account);
    setLoadingShareUsers(true);
    try {
      const response = await userAPI.getAll();
      const users = Array.isArray(response.data?.users) ? response.data.users : [];
      const ownerId = account?.owner?._id ? String(account.owner._id) : null;

      const eligibleUsers = users
        .filter((candidate) => candidate?.id)
        .filter((candidate) => candidate?.isActive !== false)
        .filter((candidate) => String(candidate.id) !== ownerId)
        .filter((candidate) => candidate?.role !== 'owner');

      const eligibleUserIdSet = new Set(eligibleUsers.map((candidate) => String(candidate.id)));
      const preselected = (account.sharedUsers || [])
        .map((entry) => String(entry.userId || ''))
        .filter((id) => eligibleUserIdSet.has(id));

      setAvailableShareUsers(eligibleUsers);
      setSelectedUserIds([...new Set(preselected)]);
    } catch (err) {
      setAvailableShareUsers([]);
      setSelectedUserIds([]);
      setError(getApiErrorMessage(err, 'Failed to load users for sharing'));
    } finally {
      setLoadingShareUsers(false);
    }
  };

  const closeShareModal = () => {
    if (sharingSubmitting) return;
    setShareModalAccount(null);
    setAvailableShareUsers([]);
    setSelectedUserIds([]);
  };

  const handleShareSelectionChange = (event) => {
    const { value, checked } = event.target;
    setSelectedUserIds((current) => {
      const currentSet = new Set(current);
      if (checked) {
        currentSet.add(value);
      } else {
        currentSet.delete(value);
      }
      return [...currentSet];
    });
  };

  const handleSaveShare = async () => {
    if (!shareModalAccount?._id) return;
    try {
      setSharingSubmitting(true);
      await accountAPI.syncShare(shareModalAccount._id, { userIds: selectedUserIds });
      showSuccess('Account sharing updated successfully');
      closeShareModal();
      await fetchAccounts({ silent: true });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to share account'));
    } finally {
      setSharingSubmitting(false);
    }
  };

  if (loading) return <div className="loading">Loading accounts...</div>;

  return (
    <main className="account-management users-page" aria-label="My Accounts">
      <header className="account-page-header users-header">
        <div>
          <h2>My Accounts</h2>
          <p>Manage account access, sharing, and view banner ads and ad channels for each account.</p>
        </div>
        {user?.twoFactorEnabled === false && <button type="button" className="btn btn-secondary"
          onClick={() => setShowTwoFactorSetup(true)}>Enable 2FA</button>}
        {refreshing && <span className="users-refresh-status">Refreshing…</span>}
      </header>
      {showTwoFactorSetup && <TwoFactorSetup onDismiss={() => setShowTwoFactorSetup(false)} />}

      {canCreateAccount && (
        <section className="account-create-card users-card">
          <h3>Add Account</h3>
          <form className="account-create-form" onSubmit={handleCreateAccount}>
            <label className="account-create-field">
              <span className="account-list-label">Account name</span>
              <input
                type="text"
                value={newAccountName}
                onChange={(e) => setNewAccountName(e.target.value)}
                disabled={creatingAccount}
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={creatingAccount}>
              {creatingAccount ? 'Creating...' : 'Create Account'}
            </button>
          </form>
        </section>
      )}

      <section className="account-list-card users-card">
        <h3>All Accounts</h3>
        <div className="accounts-grid">
          {sortedAccounts.map((account) => {
          const isOwnerOfAccount = String(account?.owner?._id || '') === String(user?.id || '');
          const canonical = account.membershipMode === 'canonical';
          const canManageOwners = canonical && account.effectiveRole === 'owner';
          const canShareLegacy = !canonical && isOwner && (account.accessLevel === 'owner' || isOwnerOfAccount);
          const summary = account.summary || {};
          const sharedUsers = Array.isArray(account.sharedUsers) ? account.sharedUsers : [];

          return (
            <div key={account._id} className="account-card">
              <div className="account-card-header">
                {editingId === account._id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSaveEdit(account._id);
                    }}
                    className="edit-form"
                  >
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="edit-input"
                      aria-label="Account name"
                      autoFocus
                    />
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={Boolean(pendingAction)}
                    >
                      {pendingAction?.type === 'edit' && pendingAction.id === account._id
                        ? 'Saving…'
                        : 'Save'}
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <h3>{account.name}</h3>
                )}
              </div>

              <div className="account-card-body">
                <dl className="account-details">
                  <div className="account-info">
                    <dt className="label">{canonical ? 'Primary Owner' : 'Owner'}</dt>
                    <dd className="value">{account.owner?.email || account.email || '-'}</dd>
                  </div>
                  <div className="account-info">
                    <dt className="label">{canonical ? 'Your access' : 'Shared Users'}</dt>
                    <dd className="value">
                      {canonical ? (
                        <span className="account-role-badge">{canManageOwners ? 'Owner' : 'Editor'}</span>
                      ) : (summary.sharedUsersCount || sharedUsers.length || 0)}
                    </dd>
                  </div>
                  <div className="account-info">
                    <dt className="label">Created</dt>
                    <dd className="value">{account.createdAt ? new Date(account.createdAt).toLocaleDateString() : '-'}</dd>
                  </div>
                  <div className="account-info">
                    <dt className="label">Updated</dt>
                    <dd className="value">{account.updatedAt ? new Date(account.updatedAt).toLocaleDateString() : '-'}</dd>
                  </div>
                </dl>

                <div className="account-stats">
                  <div className="stat">
                    <span className="stat-label">Ad Channels</span>
                    <span className="stat-value">{summary.inventoryCount || 0}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">Banner Ads</span>
                    <span className="stat-value">{summary.adUnitCount || 0}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">Impressions</span>
                    <span className="stat-value">{summary.impressions || 0}</span>
                  </div>
                  <div className="stat">
                    <span className="stat-label">Clicks</span>
                    <span className="stat-value">{summary.clicks || 0}</span>
                  </div>
                </div>

                {canShareLegacy && (
                  <div className="share-section">
                    <h4>Shared Access</h4>
                    {sharedUsers.length === 0 && <p className="share-empty">No shared users yet.</p>}
                    {sharedUsers.map((entry) => (
                      <div key={`${account._id}-${entry.userId}`} className="share-row">
                        <span className="share-email">{entry.name ? `${entry.name} — ${entry.email}` : entry.email}</span>
                        <span className="share-level">{entry.accessLevel || 'editor'}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {editingId !== account._id && (!canonical || canManageOwners) && (
                <div className="account-card-footer">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => handleStartEdit(account)}
                    disabled={Boolean(pendingAction)}
                  >
                    Edit Name
                  </button>
                  {canManageOwners && (
                    <button type="button" className="btn btn-primary" onClick={() => openOwners(account)}
                      disabled={Boolean(pendingAction)}>
                      Manage Owners
                    </button>
                  )}
                  {canShareLegacy && (
                    <>
                      <button
                        className="btn btn-primary"
                        onClick={() => openShareModal(account)}
                        disabled={Boolean(pendingAction)}
                      >
                        Share
                      </button>
                      <button
                        className="btn btn-danger"
                        onClick={() => handleDeleteAccount(account)}
                        disabled={Boolean(pendingAction)}
                      >
                        {pendingAction?.type === 'delete' && pendingAction.id === account._id
                          ? 'Deleting…'
                          : 'Delete'}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
          })}
        </div>
        {sortedAccounts.length === 0 && (
          <div className="no-accounts">
            <p>
              {isOwner
                ? 'No accounts found.'
                : 'No account has been shared with you yet. Please contact the account owner.'}
            </p>
          </div>
        )}
      </section>

      {ownersAccount && ownersAccount._id === currentAccount?.id && (
        <AccountOwnersDialog key={ownersAccount._id} account={ownersAccount} userId={user?.id}
          onClose={() => setOwnersAccount(null)}
          onChanged={showSuccess}
          onSelfRemoved={() => {
            setOwnersAccount(null);
            showSuccess('Owner access removed. Sign in again to use your Editor access.');
            logout();
          }} />
      )}

      <Modal
        isOpen={Boolean(shareModalAccount)}
        title="Share Account"
        onClose={closeShareModal}
        contentClassName="account-share-modal"
        closeOnEscape={false}
        closeOnOverlay={false}
      >
        <div className="share-modal">
          <p className="share-modal-account-name">
            Account: <strong>{shareModalAccount?.name || '-'}</strong>
          </p>

          {loadingShareUsers ? (
            <p className="share-empty">Loading users...</p>
          ) : availableShareUsers.length === 0 ? (
            <p className="share-empty">No users available to share with.</p>
          ) : (
            <>
              <p className="share-modal-label">Select users</p>
              <div className="selectable-checkbox-list share-checkbox-list" role="group" aria-label="Share account users">
                {orderedShareUsers.map((candidate) => (
                  <label key={candidate.id} className="selectable-checkbox-item share-checkbox-item">
                    <input
                      type="checkbox"
                      value={candidate.id}
                      checked={selectedUserIds.includes(String(candidate.id))}
                      onChange={handleShareSelectionChange}
                      disabled={sharingSubmitting}
                    />
                    <span>{`${candidate.name || 'User'} — ${candidate.email}`}</span>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="share-modal-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={closeShareModal}
              disabled={sharingSubmitting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSaveShare}
              disabled={sharingSubmitting || loadingShareUsers}
            >
              {sharingSubmitting ? 'Saving...' : 'Share'}
            </button>
          </div>
        </div>
      </Modal>
    </main>
  );
}

export default AccountManagement;
