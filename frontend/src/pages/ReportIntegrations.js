import React, { useEffect, useState } from 'react';
import OwnerTwoFactorDialog from '../components/OwnerTwoFactorDialog';
import { useAuth } from '../contexts/AuthContext';
import { reportIntegrationAPI } from '../services/api';
import { getApiErrorMessage } from '../utils/apiError';
import { canManageAccount } from '../utils/accountPermissions';
import '../styles/ReportIntegrations.css';

const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function getReportApiUrl(accountId, origin) {
  return new URL(`/api/v1/reports/accounts/${encodeURIComponent(accountId)}/performance`, origin).href;
}

function CopyField({ value, label, onCopy, secret = false }) {
  return (
    <div className="report-integration-copy-field">
      <input aria-label={label} type={secret ? 'password' : 'text'} readOnly value={value}
        onFocus={(event) => event.target.select()} />
      <button type="button" className="btn btn-secondary report-integration-copy-button"
        aria-label={`Copy ${label}`} title={`Copy ${label}`} onClick={() => onCopy(value, label)}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="8" y="8" width="12" height="12" rx="2" />
          <path d="M16 4H6a2 2 0 0 0-2 2v10" />
        </svg>
      </button>
    </div>
  );
}

function getTokenStatus(entry) {
  if (entry.revokedAt) return 'Revoked';
  return Date.parse(entry.expiresAt) <= Date.now() ? 'Expired' : 'Active';
}

export default function ReportIntegrations() {
  const { currentAccount } = useAuth();
  const accountId = currentAccount?.id;
  const accountRole = currentAccount?.effectiveRole;
  const canManage = canManageAccount(accountRole);
  const [details, setDetails] = useState(null);
  const [label, setLabel] = useState('');
  const [generatedToken, setGeneratedToken] = useState(null);
  const [ownerVerification, setOwnerVerification] = useState(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    if (!canManage || !accountId) return undefined;
    const controller = new AbortController();
    reportIntegrationAPI.get(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setDetails(data);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(failure, 'Unable to load reporting integrations.'));
    });
    return () => controller.abort();
  }, [canManage, accountId]);

  const copyValue = async (value, fieldLabel) => {
    setError('');
    setFeedback('');
    try {
      await navigator.clipboard.writeText(value);
      setFeedback(`${fieldLabel} copied.`);
    } catch {
      setError(`Unable to copy the ${fieldLabel}. Try again from this tab.`);
    }
  };

  const verify = (options, action) => {
    setError('');
    setFeedback('');
    setOwnerVerification({
      ...options,
      onVerify: (twoFactorToken) => action({ expectedAccountId: accountId, twoFactorToken })
    });
  };

  const createToken = (event) => {
    event.preventDefault();
    const tokenName = label.trim();
    if (!tokenName || ownerVerification) return;
    verify({
      title: 'Generate API Token',
      message: 'Enter your authenticator code to generate a reporting API token for this account.',
      confirmLabel: 'Verify & Generate'
    }, async (accountGuard) => {
      const { data } = await reportIntegrationAPI.createToken({ label: tokenName, ...accountGuard });
      const { id, token, ...entry } = data;
      setDetails((previous) => ({ ...previous, tokens: [{ _id: id, ...entry }, ...previous.tokens] }));
      setGeneratedToken({ id, value: token });
      setLabel('');
      setFeedback('Reporting API token generated.');
    });
  };

  const adoptToken = (entry) => verify({
    title: 'Approve Account Token',
    message: `Approve ${entry.label} as an account token. Its value and expiry stay the same, and n8n can keep using it if its original issuer loses Owner access.`,
    confirmLabel: 'Verify & Approve'
  }, async (accountGuard) => {
    await reportIntegrationAPI.adoptToken(entry._id, accountGuard);
    setDetails((previous) => ({
      ...previous,
      tokens: previous.tokens.map((tokenEntry) => tokenEntry._id === entry._id
        ? { ...tokenEntry, kind: 'account', canAdopt: false }
        : tokenEntry)
    }));
    setFeedback('Account token approved. The existing n8n credential remains valid until expiry or revocation.');
  });

  const hideGeneratedToken = (id) => {
    setGeneratedToken((previous) => previous?.id === id ? null : previous);
  };

  const revokeToken = (entry) => verify({
    title: 'Revoke API Token',
    message: `Revoke ${entry.label} to stop reporting access now. Any workflow using this token will need a replacement.`,
    confirmLabel: 'Verify & Revoke',
    danger: true
  }, async (accountGuard) => {
    await reportIntegrationAPI.revokeToken(entry._id, accountGuard);
    const revokedAt = new Date().toISOString();
    setDetails((previous) => ({
      ...previous,
      tokens: previous.tokens.map((tokenEntry) => tokenEntry._id === entry._id
        ? { ...tokenEntry, revokedAt, canAdopt: false }
        : tokenEntry)
    }));
    hideGeneratedToken(entry._id);
    setFeedback('Reporting API token revoked.');
  });

  const deleteToken = (entry) => verify({
    title: 'Delete API Token',
    message: `Permanently delete ${entry.label}. Any workflow still using it will need a replacement.`,
    confirmLabel: 'Verify & Delete',
    danger: true
  }, async (accountGuard) => {
    await reportIntegrationAPI.deleteToken(entry._id, accountGuard);
    setDetails((previous) => ({ ...previous, tokens: previous.tokens.filter(({ _id }) => _id !== entry._id) }));
    hideGeneratedToken(entry._id);
    setFeedback('Reporting API token deleted.');
  });

  return (
    <main className="report-integrations" aria-label="Reporting Integrations">
      <header className="users-header report-integration-page-header">
        <h2>Reporting Integrations</h2>
        {currentAccount?.name && <p>{currentAccount.name}</p>}
      </header>
      {!canManage && <p role="alert">Only an Owner or Administrator can manage reporting integrations.</p>}
      {canManage && !accountId && <p role="status">Select an account to manage reporting integrations.</p>}
      {error && <p className="report-integration-feedback report-integration-message" role="alert">{error}</p>}
      {feedback && <p className="report-integration-feedback" role="status">{feedback}</p>}
      {canManage && accountId && !details && !error && <p role="status">Loading integrations…</p>}
      {canManage && details && (
        <section className="users-card report-integration-card" aria-labelledby="integration-api-title">
          <h3 id="integration-api-title">API URL</h3>
          <CopyField label="API URL" value={getReportApiUrl(accountId, window.location.origin)} onCopy={copyValue} />
          <p className="report-integration-note report-integration-api-note">
            Use a reporting token as a Bearer credential in n8n. Reports use UTC. Latest completed date: {details.lastClosedDate}.
          </p>
          <form className="report-integration-token-form" onSubmit={createToken}>
            <label>Token name<input value={label} maxLength={80} onChange={(event) => setLabel(event.target.value)}
              required disabled={Boolean(ownerVerification)} /></label>
            <button type="submit" className="btn btn-primary" disabled={Boolean(ownerVerification)}>Generate API Token</button>
          </form>
          {generatedToken && <div className="report-integration-token">
            <p className="report-integration-note">Copy your new token before closing this field.</p>
            <div className="report-integration-token-value">
              <CopyField label="Generated API token" secret value={generatedToken.value} onCopy={copyValue} />
              <button type="button" className="btn btn-secondary" onClick={() => setGeneratedToken(null)}>Hide Token</button>
            </div>
          </div>}
          {details.tokens.length > 0 && <ul className="report-integration-list" aria-label="Integration tokens">
            {details.tokens.map((entry) => {
              const status = getTokenStatus(entry);
              return (
                <li key={entry._id} className="report-integration-token-row">
                  <div>
                    <div className="report-integration-token-heading">
                      <strong>{entry.label}</strong>
                      <span className="report-integration-token-status" data-status={status}>{status}</span>
                    </div>
                    <p className="report-integration-note">
                      {entry.kind === 'account' && 'Account token · '}Expires {formatDate.format(new Date(entry.expiresAt))}
                    </p>
                  </div>
                  <div className="report-integration-token-actions">
                    {entry.canAdopt && <button type="button" className="btn btn-secondary" disabled={Boolean(ownerVerification)}
                      aria-label={`Approve ${entry.label} as account token`} onClick={() => adoptToken(entry)}>
                      Approve as Account Token
                    </button>}
                    {status === 'Active' && (
                      <button type="button" className="btn btn-secondary" disabled={Boolean(ownerVerification)}
                        aria-label={`Revoke ${entry.label}`} onClick={() => revokeToken(entry)}>Revoke</button>
                    )}
                    <button type="button" className="btn btn-danger" disabled={Boolean(ownerVerification)}
                      aria-label={`Delete ${entry.label}`} onClick={() => deleteToken(entry)}>Delete</button>
                  </div>
                </li>
              );
            })}
          </ul>}
        </section>
      )}
      {canManage && ownerVerification && (
        <OwnerTwoFactorDialog request={ownerVerification} isOwner={accountRole === 'owner'}
          onClose={() => setOwnerVerification(null)}
          contentClassName={`report-integration-verification${ownerVerification.danger ? ' report-integration-verification-danger' : ''}`} />
      )}
    </main>
  );
}
