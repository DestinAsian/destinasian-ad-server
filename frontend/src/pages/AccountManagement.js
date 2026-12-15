import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import Modal from '../components/Modal';
import AccountAccess, { AccountMembers } from '../components/AccountAccess';
import AccountOwnershipTransfer from '../components/AccountOwnershipTransfer';
import OwnerTwoFactorDialog from '../components/OwnerTwoFactorDialog';
import TwoFactorSetup from './TwoFactorSetup';
import { accountAPI, userAPI } from '../services/api';
import { useToast } from '../contexts/ToastContext';
import { useConfirm } from '../contexts/ConfirmContext';
import { getApiErrorMessage } from '../utils/apiError';
import { accountRoleLabels, canManageAccount, isPlatformAdmin } from '../utils/accountPermissions';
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
  const [managedAccountId, setManagedAccountId] = useState(null);
  const [memberRevisions, setMemberRevisions] = useState({});
  const [accessVerification, setAccessVerification] = useState(null);
  const accountAccessSection = useRef(null);
  const [showTwoFactorSetup, setShowTwoFactorSetup] = useState(false);

  const [shareModalAccount, setShareModalAccount] = useState(null);
  const [availableShareUsers, setAvailableShareUsers] = useState([]);
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [loadingShareUsers, setLoadingShareUsers] = useState(false);
  const [sharingSubmitting, setSharingSubmitting] = useState(false);

  const isOwner = user?.role === 'owner';
  const canCreateAccount = isPlatformAdmin(user);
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

  const activeAccountId = currentAccount?.id;
  const transferableAccounts = sortedAccounts.filter(({ membershipMode, effectiveRole }) =>
    membershipMode === 'canonical' && effectiveRole === 'owner');
  const showAccountAccess = Boolean(activeAccountId && managedAccountId === activeAccountId
    && currentAccount.membershipMode === 'canonical' && currentAccount.effectiveRole === 'owner');

  useEffect(() => {
    setManagedAccountId((openedId) => openedId === activeAccountId ? openedId : null);
    setAccessVerification((request) => request?.accountId === activeAccountId ? request : null);
  }, [activeAccountId]);

  useEffect(() => {
    if (showAccountAccess) accountAccessSection.current?.focus();
  }, [showAccountAccess, activeAccountId]);

  const selectAccountForAccess = async (accountId) => {
    if (pendingAction) return false;
    if (accountId === activeAccountId) return true;

    setPendingAction({ type: 'access', id: accountId });
    try {
      const result = await selectAccount(accountId);
      if (!result.success) setError(result.error || 'Unable to select this account.');
      return result.success;
    } finally {
      setPendingAction(null);
    }
  };

  const openAccess = async (account) => {
    if (!await selectAccountForAccess(account._id)) return;
    if (showAccountAccess && account._id === activeAccountId) {
      accountAccessSection.current?.focus();
      return;
    }
    setManagedAccountId(account._id);
  };

  const showSuccess = (message) => {
    setSuccessMessage(message);
  };

  const refreshMembers = (accountId) => {
    setMemberRevisions((previous) => ({ ...previous, [accountId]: (previous[accountId] || 0) + 1 }));
  };

  const confirmAccessChange = async (accountId, { mutate, success, signOutAfterSuccess, ...request }) => {
    if (accessVerification || !await selectAccountForAccess(accountId)) return;
    setAccessVerification({
      ...request,
      accountId,
      failure: 'Unable to update account access.',
      onVerify: async (twoFactorToken) => {
        try {
          await mutate(twoFactorToken);
        } catch (error) {
          if (['ACCOUNT_MEMBER_CHANGED', 'ACCOUNT_MEMBER_EXISTS', 'ACCOUNT_TRANSFER_ADMINISTRATOR_REQUIRED',
            'ACCOUNT_TRANSFER_TARGET_INELIGIBLE', 'ACCOUNT_TRANSFER_ACCESS_INCOMPLETE'].includes(error.response?.data?.code)) {
            refreshMembers(accountId);
          }
          throw error;
        }
        showSuccess(success);
        if (signOutAfterSuccess) {
          await logout();
        } else {
          refreshMembers(accountId);
        }
      }
    });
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
      <header className="account-page-header">
        <div>
          <h2>My Accounts</h2>
          <p>Manage account access and view banner ad and channel activity.</p>
        </div>
        {user?.twoFactorEnabled === false && <button type="button" className="btn btn-primary"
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
          const canViewMembers = canonical && canManageAccount(account.effectiveRole);
          const canGrantAccess = canonical && account.effectiveRole === 'owner';
          const canRename = !canonical || canViewMembers;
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
                  {!canViewMembers && (
                    <>
                      <div className="account-info">
                        <dt className="label">Owner</dt>
                        <dd className="value">{account.owner?.email || account.email || '-'}</dd>
                      </div>
                      <div className="account-info">
                        <dt className="label">{canonical ? 'Your access' : 'Shared Users'}</dt>
                        <dd className="value">
                          {canonical ? (
                            <span className="account-role-badge">{accountRoleLabels[account.effectiveRole]}</span>
                          ) : (summary.sharedUsersCount || sharedUsers.length || 0)}
                        </dd>
                      </div>
                    </>
                  )}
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

                {canViewMembers && (
                  <AccountMembers account={account} canModifyMembers={canGrantAccess}
                    revision={memberRevisions[account._id] || 0} onConfirm={confirmAccessChange}
                    disabled={Boolean(pendingAction)} viewerId={user?.id} />
                )}

                {canShareLegacy && (
                  <div className="share-section">
                    <h4>Shared Access</h4>
                    {sharedUsers.length === 0 && <p className="share-empty">No shared users yet.</p>}
                    {sharedUsers.map((entry) => (
                      <div key={`${account._id}-${entry.userId}`} className="share-row">
                        <span className="share-email">{entry.name ? `${entry.name} — ${entry.email}` : entry.email}</span>
                        <span className="account-role-badge">{accountRoleLabels[entry.accessLevel] || accountRoleLabels.editor}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {editingId !== account._id && canRename && (
                <div className="account-card-footer">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => handleStartEdit(account)}
                    disabled={Boolean(pendingAction)}
                  >
                    Edit Name
                  </button>
                  {canGrantAccess && (
                    <button type="button" className="btn btn-primary" onClick={() => openAccess(account)}
                      aria-expanded={showAccountAccess && activeAccountId === account._id}
                      aria-controls={showAccountAccess && activeAccountId === account._id ? 'manage-account-access' : undefined}
                      disabled={Boolean(pendingAction)}>
                      Manage Access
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

      {showAccountAccess && (
        <AccountAccess key={activeAccountId} account={currentAccount} sectionRef={accountAccessSection}
          onConfirm={confirmAccessChange} disabled={Boolean(pendingAction)} />
      )}

      {transferableAccounts.length > 0 && (
        <AccountOwnershipTransfer accounts={transferableAccounts} activeAccountId={activeAccountId} revision={memberRevisions}
          onConfirm={confirmAccessChange} disabled={Boolean(pendingAction)} />
      )}

      {accessVerification && accessVerification.accountId === activeAccountId && currentAccount.effectiveRole === 'owner' && (
        <OwnerTwoFactorDialog request={accessVerification} onClose={() => setAccessVerification(null)}
          contentClassName={accessVerification.danger ? 'account-access-verification account-access-danger' : 'account-access-verification'} />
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
