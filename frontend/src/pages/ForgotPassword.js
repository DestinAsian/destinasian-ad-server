import React, { useState } from 'react';
import AuthLayout from '../components/AuthLayout';
import { useAuth } from '../contexts/AuthContext';

function ForgotPassword({ onNavigate }) {
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const { requestPasswordReset } = useAuth();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setLoading(true);

    const result = await requestPasswordReset(email);
    if (result.success) {
      setMessage(result.data?.message || 'If the account exists, reset instructions have been sent.');
    } else {
      setError(result.error);
    }

    setLoading(false);
  };

  return (
    <AuthLayout title="Forgot Password">
      {error && <div className="error-message" role="alert">{error}</div>}
      {message && <div className="info-message" role="status">{message}</div>}
      <form onSubmit={handleSubmit}>
        <div className="form-group">
          <label htmlFor="forgot-email">Email</label>
          <input
            id="forgot-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            disabled={loading}
            autoComplete="email"
          />
        </div>
        <button type="submit" className="btn-primary" disabled={loading}>
          {loading ? 'Sending...' : 'Send Reset Link'}
        </button>
      </form>
      <p className="auth-toggle">
        Remembered your password?{' '}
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

export default ForgotPassword;
