import React, { useMemo } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { sortAlphabetically } from '../utils/listOrdering';

function AccountSelector({ switching, onSwitchingChange, disabled, onBeforeSwitch }) {
  const { currentAccount, accounts, selectAccount } = useAuth();
  const { notifyError, notifySuccess } = useToast();
  const sortedAccounts = useMemo(() => sortAlphabetically(accounts), [accounts]);

  const handleSelectAccount = async (accountId) => {
    if (!accountId || accountId === currentAccount?.id || disabled || switching) return;
    if (onBeforeSwitch && !await onBeforeSwitch()) return;

    onSwitchingChange(true);
    const selectedAccount = accounts.find((account) => account.id === accountId);
    try {
      const result = await selectAccount(accountId);
      if (result?.success) {
        notifySuccess(`Switched to ${selectedAccount?.name || 'the selected account'}.`);
      } else {
        notifyError(result?.error || 'Failed to switch account.');
      }
    } catch (error) {
      notifyError(error?.message || 'Failed to switch account.');
    } finally {
      onSwitchingChange(false);
    }
  };

  if (!currentAccount) {
    return null;
  }

  if (currentAccount.effectiveRole === 'editor' && accounts.length === 1 && accounts[0].id === currentAccount.id) {
    return <span className="app-account-current-name" title={currentAccount.name}>{currentAccount.name}</span>;
  }

  return (
    <div className="app-account-switcher">
      <select
        aria-label="Account"
        value={currentAccount.id}
        onChange={(event) => handleSelectAccount(event.target.value)}
        disabled={disabled || switching}
        aria-busy={switching}
      >
        {!sortedAccounts.some((account) => account.id === currentAccount.id) && (
          <option value={currentAccount.id} disabled>Select an account</option>
        )}
        {sortedAccounts.map((account) => (
          <option key={account.id} value={account.id}>
            {account.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export default AccountSelector;
