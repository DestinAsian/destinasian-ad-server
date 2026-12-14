import React, { useEffect, useState } from 'react';
import OwnerTwoFactorDialog from '../components/OwnerTwoFactorDialog';
import { useAuth } from '../contexts/AuthContext';
import { reportIntegrationAPI } from '../services/api';
import { getApiErrorMessage } from '../utils/apiError';
import '../styles/ReportIntegrations.css';

const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export function getReportApiUrl(accountId, origin) {
  return new URL(`/api/v1/reports/accounts/${encodeURIComponent(accountId)}/performance`, origin).href;
}

export default function ReportIntegrations() {
  const { currentAccount, user } = useAuth();
  const accountId = currentAccount?.id;
  const owner = (currentAccount?.effectiveRole ?? user?.role) === 'owner';
  const [details, setDetails] = useState(null);
  const [label, setLabel] = useState('');
  const [token, setToken] = useState('');
  const [ownerVerification, setOwnerVerification] = useState(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    if (!owner || !accountId) return undefined;
    const controller = new AbortController();
    reportIntegrationAPI.get(controller.signal).then(({ data }) => {
      if (!controller.signal.aborted) setDetails(data);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(getApiErrorMessage(failure, 'Unable to load reporting integrations.'));
    });
    return () => controller.abort();
  }, [owner, accountId]);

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
      message: 'Enter your authenticator code to generate a reporting API token for this account.',
      confirmLabel: 'Verify & Generate'
    }, async (accountGuard) => {
      const { data } = await reportIntegrationAPI.createToken({ label: tokenName, ...accountGuard });
      const { id, token: generatedToken, ...entry } = data;
      setDetails((previous) => ({ ...previous, tokens: [{ _id: id, ...entry }, ...previous.tokens] }));
      setToken(generatedToken);
      setLabel('');
      setFeedback('Reporting API token generated.');
    });
  };

  const adoptToken = (entry) => verify({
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

  const revokeToken = (entry) => verify({
    message: `Enter your authenticator code to revoke ${entry.label}. The token will lose access to reports.`,
    confirmLabel: 'Verify & Revoke',
    danger: true
  }, async (accountGuard) => {
    await reportIntegrationAPI.revokeToken(entry._id, accountGuard);
    setDetails((previous) => ({ ...previous, tokens: previous.tokens.filter(({ _id }) => _id !== entry._id) }));
    setToken('');
    setFeedback('Reporting API token revoked.');
  });

  return (
    <main className="report-integrations" aria-label="Reporting Integrations">
      <header className="users-header report-integration-page-header">
        <h2>Reporting Integrations</h2>
        {currentAccount?.name && <p>{currentAccount.name}</p>}
      </header>
      {!owner && <p role="alert">Only the account owner can manage reporting integrations.</p>}
      {owner && !accountId && <p role="status">Select an account to manage reporting integrations.</p>}
      {error && <p className="report-integration-feedback report-integration-message" role="alert">{error}</p>}
      {feedback && <p className="report-integration-feedback" role="status">{feedback}</p>}
      {owner && accountId && !details && !error && <p role="status">Loading integrations…</p>}
      {owner && details && (
        <section className="users-card report-integration-card" aria-labelledby="integration-api-title">
          <h3 id="integration-api-title">API URL</h3>
          <code className="report-integration-endpoint">
            {getReportApiUrl(accountId, window.location.origin)}
          </code>
          <p className="report-integration-note">
            Use a reporting token as a Bearer credential in n8n. Reports use UTC. Latest completed date: {details.lastClosedDate}.
          </p>
          <form className="report-integration-token-form" onSubmit={createToken}>
            <label>Token name<input value={label} maxLength={80} onChange={(event) => setLabel(event.target.value)}
              required disabled={Boolean(ownerVerification)} /></label>
            <button type="submit" className="btn btn-primary" disabled={Boolean(ownerVerification)}>Generate API Token</button>
          </form>
          {token && <div className="report-integration-token">
            <p className="report-integration-note">Copy this token now. It is shown once.</p>
            <input aria-label="Generated API token" readOnly value={token} onFocus={(event) => event.target.select()} />
            <button type="button" className="btn btn-secondary" onClick={() => setToken('')}>Hide Token</button>
          </div>}
          {details.tokens.length > 0 && <ul className="report-integration-list" aria-label="Integration tokens">
            {details.tokens.map((entry) => <li key={entry._id} className="report-integration-token-row">
              <div>
                <strong>{entry.label}</strong>
                <p className="report-integration-note">
                  {entry.kind === 'account' && 'Account token · '}Expires {formatDate.format(new Date(entry.expiresAt))}
                </p>
              </div>
              <div className="report-integration-token-actions">
                {entry.canAdopt && <button type="button" className="btn btn-secondary" disabled={Boolean(ownerVerification)}
                  aria-label={`Approve ${entry.label} as account token`} onClick={() => adoptToken(entry)}>
                  Approve as Account Token
                </button>}
                <button type="button" className="btn btn-secondary" disabled={Boolean(ownerVerification)}
                  aria-label={`Revoke ${entry.label}`} onClick={() => revokeToken(entry)}>Revoke</button>
              </div>
            </li>)}
          </ul>}
        </section>
      )}
      {ownerVerification && <OwnerTwoFactorDialog request={ownerVerification} onClose={() => setOwnerVerification(null)} />}
    </main>
  );
}
