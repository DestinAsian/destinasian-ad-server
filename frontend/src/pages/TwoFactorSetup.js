import React, { useEffect, useRef, useState } from 'react';
import AuthLayout from '../components/AuthLayout';
import { useAuth } from '../contexts/AuthContext';

function TwoFactorSetup() {
  const { user, startTwoFactorSetup, verifyTwoFactorSetup, logout } = useAuth();
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState('');
  const [manualEntryKey, setManualEntryKey] = useState('');
  const [token, setToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingSetup, setLoadingSetup] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const hasInitializedSetup = useRef(false);

  useEffect(() => {
    if (hasInitializedSetup.current) {
      return;
    }
    hasInitializedSetup.current = true;

    const loadSetup = async () => {
      setLoadingSetup(true);
      setError('');
      const result = await startTwoFactorSetup();
      if (result.success) {
        setQrCodeDataUrl(result.data.qrCodeDataUrl || '');
        setManualEntryKey(result.data.manualEntryKey || '');
      } else {
        setError(result.error);
      }
      setLoadingSetup(false);
    };

    loadSetup();
  }, [startTwoFactorSetup]);

  const handleVerify = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setSuccess('');

    const result = await verifyTwoFactorSetup(token);
    if (result.success) {
      setSuccess('Two-factor authentication enabled successfully.');
      setToken('');
    } else {
      setError(result.error);
    }

    setLoading(false);
  };

  return (
    <AuthLayout title="Set Up Two-Factor Authentication" className="auth-card-2fa">
      <p className="info-message">
        Owner account protection is required. Scan this QR code in Google Authenticator and enter a 6-digit code.
      </p>
      <p className="auth-session-note">Signed in as: <strong>{user?.email}</strong></p>
      {error && <div className="error-message" role="alert">{error}</div>}
      {success && <div className="info-message" role="status">{success}</div>}

      {loadingSetup ? (
        <p className="auth-session-note" role="status">Loading 2FA setup...</p>
      ) : (
        <>
          <div className="auth-2fa-methods">
            {qrCodeDataUrl && (
              <div className="auth-qr">
                <img src={qrCodeDataUrl} alt="2FA QR Code" width="220" height="220" />
              </div>
            )}
            <div className="token-box">
              <div className="token-label">Manual Entry Key</div>
              <div className="token-value">{manualEntryKey || '-'}</div>
            </div>
          </div>

          <form onSubmit={handleVerify}>
            <div className="form-group">
              <label htmlFor="setup-authenticator-code">Authenticator Code</label>
              <input
                id="setup-authenticator-code"
                type="text"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                disabled={loading}
              />
            </div>
            <button type="submit" className="btn-primary" disabled={loading}>
              {loading ? 'Verifying...' : 'Enable 2FA'}
            </button>
          </form>
          <button
            type="button"
            className="btn-secondary"
            onClick={logout}
          >
            Logout
          </button>
        </>
      )}
    </AuthLayout>
  );
}

export default TwoFactorSetup;
