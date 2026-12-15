import React, { useEffect, useRef, useState } from 'react';
import AuthLayout from '../components/AuthLayout';
import Modal from '../components/Modal';
import { useAuth } from '../contexts/AuthContext';

function TwoFactorSetup({ onDismiss } = {}) {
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
      onDismiss?.();
    } else {
      setError(result.error);
    }

    setLoading(false);
  };

  const title = 'Set Up Two-Factor Authentication';
  const content = (
    <>
      <p className="info-message">Scan this QR code in your authenticator app and enter a 6-digit code.</p>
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
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                disabled={loading}
              />
            </div>
            <div className="auth-2fa-actions">
              <button type="submit" className={onDismiss ? 'confirm-dialog-button confirm-dialog-button-primary' : 'btn-primary'}
                disabled={loading}>
                {loading ? 'Verifying...' : 'Enable 2FA'}
              </button>
              <button type="button" className={onDismiss ? 'confirm-dialog-button' : 'btn-secondary'}
                onClick={onDismiss || logout}>
                {onDismiss ? 'Cancel' : 'Logout'}
              </button>
            </div>
          </form>
        </>
      )}
    </>
  );

  if (onDismiss) {
    return <Modal isOpen title={title} fullScreen={false} closeDisabled={loading}
      closeOnEscape={!loading} closeOnOverlay={!loading} contentClassName="auth-card-2fa account-two-factor-modal"
      onClose={() => { if (!loading) onDismiss(); }}>{content}</Modal>;
  }
  return <AuthLayout title={title} className="auth-card-2fa">{content}</AuthLayout>;
}

export default TwoFactorSetup;
