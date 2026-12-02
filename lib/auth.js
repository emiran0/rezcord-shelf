// Admin accounts from .env:  ADMIN_USERS=name:password,name2:password2
// Everyone else is a guest. Sessions are signed cookies (no server-side store),
// valid for a year so admins stay signed in on their phones.

import crypto from 'node:crypto';
import fs from 'node:fs';

const COOKIE = 'rezcord_session';
// Cookie name from before the rename; still accepted so admins stay signed in.
const OLD_COOKIE = 'crate_session';
const YEAR = 365 * 24 * 3600;
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();
const b64u = (s) => Buffer.from(s).toString('base64url');

export function createAuth({ usersEnv, secretFile, log }) {
  const users = new Map(); // lowercase name -> { name, digest }
  for (const pair of String(usersEnv || '').split(',')) {
    const i = pair.indexOf(':');
    if (i < 1) continue;
    const name = pair.slice(0, i).trim();
    const pass = pair.slice(i + 1);
    if (name && pass) users.set(name.toLowerCase(), { name, digest: sha256(pass) });
  }

  let secret = process.env.SESSION_SECRET;
  if (!secret) {
    try { secret = fs.readFileSync(secretFile, 'utf8').trim(); } catch { /* create below */ }
    if (!secret) {
      secret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretFile, secret, { mode: 0o600 });
    }
  }
  const hmac = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');

  // Basic brute-force protection: 8 failed sign-ins per IP per 15 minutes.
  const attempts = new Map();
  const limited = (ip) => {
    const a = attempts.get(ip);
    return !!a && a.n >= 8 && a.reset > Date.now();
  };
  const fail = (ip) => {
    const a = attempts.get(ip);
    if (!a || a.reset < Date.now()) attempts.set(ip, { n: 1, reset: Date.now() + 15 * 60e3 });
    else a.n++;
  };

  function parseCookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  function userFromReq(req) {
    const cookies = parseCookies(req);
    const tok = cookies[COOKIE] || cookies[OLD_COOKIE];
    if (!tok) return null;
    const [nameB64, exp, sig] = tok.split('.');
    if (!nameB64 || !exp || !sig) return null;
    const want = Buffer.from(hmac(`${nameB64}.${exp}`));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    if (Number(exp) * 1000 < Date.now()) return null;
    const u = users.get(Buffer.from(nameB64, 'base64url').toString().toLowerCase());
    return u ? u.name : null;
  }

  const secureFlag = (req) => (req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '');

  if (!users.size) log('no ADMIN_USERS set — everyone can edit listens, covers and the queue');
  else log(`admin accounts: ${users.size}`);

  return {
    open: users.size === 0, // no admins configured: everyone is an admin
    userFromReq,
    isAdmin: (req) => users.size === 0 || !!userFromReq(req),
    limited,
    login(req, name, pass, ip) {
      const u = users.get(String(name || '').trim().toLowerCase());
      const ok = crypto.timingSafeEqual(sha256(pass), u ? u.digest : sha256(`\0${crypto.randomUUID()}`)) && !!u;
      if (!ok) { fail(ip); return null; }
      attempts.delete(ip);
      const nameB64 = b64u(u.name);
      const exp = Math.floor(Date.now() / 1000) + YEAR;
      return { name: u.name, cookie: `${COOKIE}=${nameB64}.${exp}.${hmac(`${nameB64}.${exp}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${YEAR}${secureFlag(req)}` };
    },
    logoutCookie: (req) => [COOKIE, OLD_COOKIE].map((c) => `${c}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag(req)}`),
  };
}
