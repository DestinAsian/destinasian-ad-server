import React, { useId } from 'react';
import addyLogo from '../assets/addy-logo-pdf.png';
import '../styles/Auth.css';

export default function AuthLayout({ title, titleBesideLogo = false, className = '', children }) {
  const titleId = useId();

  return (
    <div className="app-shell">
      <main className="auth-container" aria-labelledby={titleId}>
        <section className={`auth-card ${className}`.trim()}>
          <header className={titleBesideLogo ? 'auth-card-header auth-card-header-inline' : 'auth-card-header'}>
            <img className="auth-logo" src={addyLogo} width="56" height="56" alt="addy" />
            <h1 id={titleId}>{title}</h1>
          </header>
          {children}
        </section>
      </main>
      <footer className="app-empty-footer" aria-hidden="true" />
    </div>
  );
}
