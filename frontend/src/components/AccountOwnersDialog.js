import React, { useEffect, useState } from 'react';
import Modal from './Modal';
import OwnerTwoFactorDialog from './OwnerTwoFactorDialog';
import { accountAPI } from '../services/api';
import { getApiErrorMessage } from '../utils/apiError';

export default function AccountOwnersDialog({ account, userId, onClose, onChanged, onSelfRemoved }) {
  const { _id: accountId, name } = account;
  const [members, setMembers] = useState(null);
  const [email, setEmail] = useState('');
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [verification, setVerification] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    accountAPI.getMembers(accountId, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      setMembers(data.members);
      setLoadError('');
    }).catch((error) => {
      if (!controller.signal.aborted) setLoadError(getApiErrorMessage(error, 'Unable to load account owners.'));
    });
    return () => controller.abort();
  }, [accountId, revision]);

  const addOwner = (event) => {
    event.preventDefault();
    const target = email.trim();
    if (!target) return;
    setVerification({
      message: `Enter your authenticator code to add ${target} as an Owner of ${name}.`,
      confirmLabel: 'Verify & Add Owner',
      failure: 'Unable to add Owner.',
      onVerify: async (twoFactorToken) => {
        await accountAPI.addOwner(accountId, { email: target, twoFactorToken });
        setEmail('');
        setRevision((previous) => previous + 1);
        onChanged('Owner added.');
      }
    });
  };

  const removeOwner = (member) => {
    const isSelf = String(member.userId) === String(userId);
    setVerification({
      message: `${member.email} will have Editor access to ${name}.${isSelf ? ' You will be signed out.' : ''} Enter your authenticator code to confirm.`,
      confirmLabel: 'Verify & Remove Owner',
      failure: 'Unable to remove Owner.',
      danger: true,
      onVerify: async (twoFactorToken) => {
        await accountAPI.removeOwner(accountId, member.userId, { twoFactorToken });
        if (isSelf) {
          onSelfRemoved();
        } else {
          setRevision((previous) => previous + 1);
          onChanged('Owner access removed. Editor access retained.');
        }
      }
    });
  };

  if (verification) {
    return <OwnerTwoFactorDialog request={verification} onClose={() => setVerification(null)} />;
  }

  const owners = (members || [])
    .filter(({ role }) => role === 'owner')
    .sort((first, second) => Number(second.isPrimary) - Number(first.isPrimary));
  const activeOwnerCount = owners.filter(({ status, isActive, twoFactorEnabled }) =>
    status === 'active' && isActive && twoFactorEnabled).length;

  return (
    <Modal isOpen title={`Owners · ${name}`} onClose={onClose} fullScreen={false}
      contentClassName="account-owners-modal">
      <form onSubmit={addOwner} className="account-create-form">
        <label className="account-create-field">
          <span className="account-list-label">User email</span>
          <input type="email" autoComplete="email" value={email} maxLength={254} required
            onChange={(event) => setEmail(event.target.value)} />
        </label>
        <button type="submit" className="btn btn-primary" disabled={!email.trim()}>Add Owner</button>
      </form>

      {loadError && <p className="account-owner-message account-owner-error" role="alert">{loadError}</p>}
      {!members && !loadError && <p className="account-owner-message" role="status">Loading owners…</p>}
      {members && !owners.length && <p className="account-owner-message">No owners found.</p>}
      {owners.length > 0 && (
        <ul className="account-owner-list" aria-label="Account owners">
          {owners.map((member) => (
            <li key={member.userId} className="account-owner-row">
              <div className="account-owner-identity">
                <strong>{member.name || member.email}</strong>
                {member.name && member.email && <span>{member.email}</span>}
              </div>
              <div className="account-owner-actions">
                {member.isPrimary ? <span className="account-role-badge">Primary Owner</span> : (
                  <button type="button" className="btn btn-danger"
                    aria-label={`Remove Owner ${member.email}`}
                    disabled={member.status !== 'active' || !member.userId || activeOwnerCount <= 1}
                    onClick={() => removeOwner(member)}>
                    Remove Owner
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
