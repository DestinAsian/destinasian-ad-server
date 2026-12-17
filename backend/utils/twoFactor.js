const speakeasy = require('speakeasy');
const qrcode = require('qrcode');

const TWO_FACTOR_ISSUER = process.env.TWO_FACTOR_ISSUER || 'DestinAsian Ad Server';
const TOTP_WINDOW = Number(process.env.TWO_FACTOR_WINDOW || 1);

const normalizeTotpToken = (token) => {
  if (typeof token !== 'string' && typeof token !== 'number') {
    return null;
  }

  const digits = String(token).trim();
  if (!/^\d{6}$/.test(digits)) {
    return null;
  }

  return digits;
};

const generateTwoFactorSecret = ({ email }) => {
  const secret = speakeasy.generateSecret({
    name: `${TWO_FACTOR_ISSUER}:${email}`,
    issuer: TWO_FACTOR_ISSUER,
    length: 20
  });

  return secret;
};

const getTotpStep = ({ secret, token, allowClockSkew = false }) => {
  const normalizedToken = normalizeTotpToken(token);
  if (!normalizedToken || !secret) {
    return null;
  }

  const step = 30;
  const time = Math.floor(Date.now() / 1000);
  const match = speakeasy.totp.verifyDelta({
    secret,
    encoding: 'base32',
    token: normalizedToken,
    window: allowClockSkew ? TOTP_WINDOW : 0,
    digits: 6,
    step,
    time
  });
  return match ? Math.floor(time / step) + match.delta : null;
};

const buildQrCodeDataUrl = async ({ otpauthUrl }) => {
  return qrcode.toDataURL(otpauthUrl, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 240
  });
};

module.exports = {
  generateTwoFactorSecret,
  getTotpStep,
  buildQrCodeDataUrl,
  normalizeTotpToken,
  TWO_FACTOR_ISSUER
};
