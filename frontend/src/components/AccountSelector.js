import React, { useId, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { sortAlphabetically } from '../utils/listOrdering';

function AccountSelector({ filterClassName }) {
  const selectId = useId();
  const { currentAccount, accounts, selectAccount } = useAuth();
  const { notifyError, notifySuccess } = useToast();
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const sortedAccounts = useMemo(() => sortAlphabetically(accounts), [accounts]);

  const handleSelectAccount = async (accountId) => {
    if (!accountId || accountId === currentAccount?.id || switchingAccount) return;

    setSwitchingAccount(true);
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
      setSwitchingAccount(false);
    }
  };

  if (!currentAccount) {
    return null;
  }

  const select = (
    <select
      id={selectId}
      value={currentAccount.id}
      onChange={(event) => handleSelectAccount(event.target.value)}
      className={filterClassName ? 'account-select dashboard-filter-select' : 'account-select'}
      disabled={switchingAccount}
      aria-busy={switchingAccount}
    >
      {sortedAccounts.map((account) => (
        <option key={account.id} value={account.id}>
          {account.name}
        </option>
      ))}
    </select>
  );

  if (filterClassName) {
    return (
      <div className={`dashboard-filter-field ${filterClassName}`}>
        <label htmlFor={selectId} className="account-list-label">Account</label>
        {select}
      </div>
    );
  }

  return (
    <div className="account-selector">
      <div className="account-header">
        <label htmlFor={selectId} className="account-label">Account:</label>
        <div className="account-dropdown">{select}</div>
      </div>
    </div>
  );
}

export default AccountSelector;
