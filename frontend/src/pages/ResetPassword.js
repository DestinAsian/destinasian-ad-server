import React, { useEffect, useState } from 'react';
import AuthLayout from '../components/AuthLayout';
import { useAuth } from '../contexts/AuthContext';

function ResetPassword({ onNavigate, initialToken = '' }) {
  const [token, setToken] = useState(initialToken || '');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const { resetPassword } = useAuth();

  useEffect(() => {
    if (initialToken) {
      setToken(initialToken);
    }
  }, [initialToken]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setMessage('');

    if (password !== passwordConfirm) {
      setError('Passwords do not match');
      return;
    }

    if (!token) {
      setError('This password reset link is missing or invalid. Request a new link.');
      return;
    }

    if (password.length < 12) {
      setError('Password must be at least 12 characters');
      return;
    }

    setLoading(true);
    const result = await resetPassword(token, password, passwordConfirm);
    if (result.success) {
      setMessage(result.data?.message || 'Password reset successful');
      setPassword('');
      setPasswordConfirm('');
      setTimeout(() => onNavigate('login'), 800);
    } else {
      setError(result.error);
    }
    setLoading(false);
  };

  return (
    <AuthLayout title="Reset Password">
      {error && <div className="error-message" role="alert">{error}</div>}
      {message && <div className="info-message" role="status">{message}</div>}
      {!token && (
        <div className="error-message" role="alert">
          This password reset link is missing or invalid. Request a new link.
        </div>
      )}
      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label htmlFor="reset-new-password">New Password</label>
          <input
            id="reset-new-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            disabled={loading}
            minLength="12"
            maxLength="128"
            autoComplete="new-password"
          />
        </div>
        <div className="form-group">
          <label htmlFor="reset-confirm-password">Confirm New Password</label>
          <input
            id="reset-confirm-password"
            type="password"
            value={passwordConfirm}
            onChange={(e) => setPasswordConfirm(e.target.value)}
            required
            disabled={loading}
            minLength="12"
            maxLength="128"
            autoComplete="new-password"
          />
        </div>
        <button type="submit" className="btn-primary" disabled={loading || !token}>
          {loading ? 'Resetting...' : 'Reset Password'}
        </button>
      </form>
      <p className="auth-toggle">
        {!token && (
          <button
            type="button"
            className="link-button auth-recovery-action"
            onClick={() => onNavigate('forgot')}
          >
            Request a new reset link
          </button>
        )}
        <button
          type="button"
          className="link-button"
          onClick={() => onNavigate('login')}
        >
          Back to login
        </button>
      </p>
    </AuthLayout>
  );
}

export default ResetPassword;
