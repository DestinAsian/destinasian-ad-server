import React, { useEffect, useState } from 'react';
import { accountAPI } from '../services/api';
import { getApiErrorMessage } from '../utils/apiError';
import { accountRoleLabels } from '../utils/accountPermissions';

const roleOrder = { owner: 0, administrator: 1, editor: 2 };

export default function AccountAccess({ account, sectionRef, onConfirm, disabled }) {
  const { id: accountId, name } = account;
  const [email, setEmail] = useState('');
  const [grantRole, setGrantRole] = useState('editor');

  const grantAccess = (event) => {
    event.preventDefault();
    const target = email.trim();
    if (!target) return;
    const roleLabel = accountRoleLabels[grantRole];
    onConfirm(accountId, {
      title: `Grant ${roleLabel} Access`,
      message: `Enter your authenticator code to grant ${target} ${roleLabel} access to ${name}.`,
      confirmLabel: 'Verify & Grant',
      success: `${roleLabel} access granted for ${name}.`,
      mutate: async (twoFactorToken) => {
        await accountAPI.grantMember(accountId, { email: target, role: grantRole, twoFactorToken });
        setEmail('');
        setGrantRole('editor');
      }
    });
  };

  return (
    <section ref={sectionRef} className="account-access-card users-card" tabIndex={-1}
      id="manage-account-access" aria-labelledby="manage-account-access-title">
      <h3 id="manage-account-access-title">Manage Access · {name}</h3>
      <form onSubmit={grantAccess} className="account-create-form account-access-form">
        <label className="account-create-field">
          <span className="account-list-label">User email</span>
          <input type="email" autoComplete="email" value={email} maxLength={254} required
            onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label className="account-create-field">
          <span className="account-list-label">Role</span>
          <select value={grantRole} onChange={(event) => setGrantRole(event.target.value)}>
            <option value="editor">Editor</option>
            <option value="administrator">Administrator</option>
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={disabled || !email.trim()}>
          Grant {accountRoleLabels[grantRole]} Access
        </button>
      </form>
    </section>
  );
}

export function AccountMembers({ account, canModifyMembers, revision, onConfirm, disabled, viewerId }) {
  const { _id: accountId, name } = account;
  const [members, setMembers] = useState(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    accountAPI.getMembers(accountId, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      setMembers(data.members);
      setLoadError('');
    }).catch((error) => {
      if (controller.signal.aborted) return;
      setMembers(null);
      setLoadError(getApiErrorMessage(error, 'Unable to load account members.'));
    });
    return () => controller.abort();
  }, [accountId, revision]);

  const changeRole = (member, nextRole) => {
    const roleLabel = accountRoleLabels[nextRole];
    onConfirm(accountId, {
      title: `Change to ${roleLabel}`,
      message: `Enter your authenticator code to change ${member.email} to ${roleLabel} on ${name}.`,
      confirmLabel: 'Verify & Change',
      success: `${member.email} is now ${roleLabel} on ${name}.`,
      mutate: (twoFactorToken) => accountAPI.updateMember(accountId, member.userId, {
        role: nextRole, expectedRole: member.role, twoFactorToken
      })
    });
  };

  const removeAccess = (member) => {
    onConfirm(accountId, {
      title: 'Remove Account Access',
      message: `Enter your authenticator code to remove ${member.email} from ${name}. This applies only to ${name}.`,
      confirmLabel: 'Verify & Remove',
      success: `Account access removed for ${member.email}.`,
      danger: true,
      mutate: (twoFactorToken) => accountAPI.removeMember(accountId, member.userId, {
        expectedRole: member.role, twoFactorToken
      })
    });
  };

  const sortedMembers = [...(members || [])].sort((first, second) =>
    roleOrder[first.role] - roleOrder[second.role] || (first.name || first.email || '').localeCompare(second.name || second.email || '')
  );

  return (
    <div className="account-members">
      <h4>Members</h4>
      {loadError && <p className="account-access-message account-access-error" role="alert">{loadError}</p>}
      {!members && !loadError && <p className="account-access-message" role="status">Loading members…</p>}
      {members?.length === 0 && <p className="account-access-message">No members found.</p>}
      {sortedMembers.length > 0 && (
        <ul className="account-access-list" aria-label={`Members of ${name}`}>
          {sortedMembers.map((member) => {
            const nextRole = member.role === 'administrator' ? 'editor' : 'administrator';
            const roleLabel = accountRoleLabels[nextRole];
            const canModify = canModifyMembers && !member.isPrimary && Boolean(member.userId);
            const needsTwoFactor = canModify && member.isActive && nextRole === 'administrator' && !member.twoFactorEnabled;
            return (
              <li key={member.id || member.userId} className="account-access-row">
                <div className="account-access-identity">
                  <strong>
                    {member.name || member.email || 'Unknown user'}
                    {viewerId && member.userId === viewerId && <span className="account-member-self"> (You)</span>}
                  </strong>
                  {member.name && member.email && <span>{member.email}</span>}
                  {member.status === 'pending' && <span>Pending access</span>}
                  {!member.isActive && <span>Login disabled</span>}
                  {needsTwoFactor && <span>2FA required for Administrator access</span>}
                </div>
                <span className="account-role-badge">{accountRoleLabels[member.role]}</span>
                {canModify && (
                  <div className="account-access-actions">
                    {member.isActive && (
                      <button type="button" className="btn btn-secondary" disabled={disabled || needsTwoFactor}
                        aria-label={`Change ${member.email} to ${roleLabel}`}
                        onClick={() => changeRole(member, nextRole)}>
                        Change to {roleLabel}
                      </button>
                    )}
                    <button type="button" className="btn btn-danger" disabled={disabled}
                      aria-label={`Remove account access for ${member.email}`}
                      onClick={() => removeAccess(member)}>
                      Remove Account Access
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
