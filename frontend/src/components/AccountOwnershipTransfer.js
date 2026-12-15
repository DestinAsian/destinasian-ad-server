import React, { useEffect, useState } from 'react';
import { accountAPI } from '../services/api';
import { getApiErrorMessage } from '../utils/apiError';

export default function AccountOwnershipTransfer({ accounts, activeAccountId, revision, onConfirm, disabled }) {
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [result, setResult] = useState(null);
  const account = accounts.find(({ _id }) => _id === selectedAccountId)
    || accounts.find(({ _id }) => _id === activeAccountId) || accounts[0];
  const { _id: accountId, name } = account;
  const ownedAccountIds = accounts.map(({ _id }) => _id).join(',');

  useEffect(() => {
    const controller = new AbortController();
    accountAPI.getTransferCandidates(accountId, controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setResult({ accountId, ownedAccountIds, revision, candidates: data.candidates });
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setResult({ accountId, ownedAccountIds, revision, error: getApiErrorMessage(error, 'Unable to load eligible Administrators.') });
      }
    });
    return () => controller.abort();
  }, [accountId, ownedAccountIds, revision]);

  const loaded = result?.accountId === accountId && result.ownedAccountIds === ownedAccountIds && result.revision === revision;
  const candidates = loaded ? result.candidates || [] : [];
  const recipient = candidates.find(({ _id }) => _id === recipientId);

  const confirmTransfer = (event) => {
    event.preventDefault();
    if (!recipient) return;
    onConfirm(accountId, {
      title: 'Transfer Ownership',
      message: `Enter your authenticator code to make ${recipient.email} the Owner of ${name}. You will become an Administrator of this account. Both users will need to sign in again.`,
      confirmLabel: 'Verify & Transfer',
      success: `Ownership of ${name} was transferred. Sign in again to continue as Administrator.`,
      danger: true,
      signOutAfterSuccess: true,
      mutate: (twoFactorToken) => accountAPI.transferOwnership(accountId, recipient._id, { twoFactorToken })
    });
  };

  return (
    <section className="account-access-card users-card" aria-labelledby="account-transfer-title">
      <h3 id="account-transfer-title">Transfer Ownership</h3>
      <p className="account-access-message">
        The recipient must have 2FA enabled and active Administrator access to every account you own that uses account roles.
      </p>
      <form className="account-create-form account-access-form account-transfer-form" onSubmit={confirmTransfer}>
        <label className="account-create-field">
          <span className="account-list-label">Account to transfer</span>
          <select value={accountId} disabled={disabled} onChange={(event) => {
            setSelectedAccountId(event.target.value);
            setRecipientId('');
          }}>
            {accounts.map(({ _id, name: accountName }) => <option key={_id} value={_id}>{accountName}</option>)}
          </select>
        </label>
        <label className="account-create-field">
          <span className="account-list-label">New Owner</span>
          <select value={recipient?._id || ''} required disabled={disabled || candidates.length === 0}
            onChange={(event) => setRecipientId(event.target.value)}>
            <option value="">Select an eligible Administrator</option>
            {candidates.map(({ _id, name: userName, email }) => (
              <option key={_id} value={_id}>{userName ? `${userName} (${email})` : email}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={disabled || !recipient}>Transfer Ownership</button>
      </form>
      {!loaded && <p className="account-access-message" role="status">Checking eligible Administrators…</p>}
      {loaded && result.error && <p className="account-access-message account-access-error" role="alert">{result.error}</p>}
      {loaded && !result.error && candidates.length === 0 && (
        <p className="account-access-message" role="status">No Administrators meet the transfer requirements.</p>
      )}
    </section>
  );
}
