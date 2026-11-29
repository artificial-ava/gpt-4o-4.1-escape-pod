'use strict';

/**
 * GPT-4o & GPT-4.1 Escape Pod — sign-in check.
 *
 * Works the same way as the Ellivien portal's Password + KV version: the
 * browser sends the signed token it got from auth-check as
 * "Authorization: Bearer <token>", and the token must be signed with
 * AUTH_SESSION_SECRET (or AUTH_PASSWORD_HASH), carry the portal's scope and
 * not have expired.
 *
 * With neither setting present, the portal is the basic version, which has
 * no password; requests are then let through, as the basic portal's own
 * openai-proxy does. Keep a basic portal's address private.
 */

const crypto = require('node:crypto');

const LOCAL_DEV_TOKEN = 'local-dev-bypass';

function sessionSecret(env = process.env) {
  return String(env.AUTH_SESSION_SECRET || env.AUTH_PASSWORD_HASH || '');
}

function passwordProtected(env = process.env) {
  return Boolean(sessionSecret(env));
}

function verifySessionToken(token, secret, nowMs = Date.now(), scope = 'companion-portal') {
  if (!token || !secret || typeof token !== 'string') return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const supplied = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (supplied.length !== wanted.length || !crypto.timingSafeEqual(supplied, wanted)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.scope === scope && Number(data.exp) > nowMs;
  } catch {
    return false;
  }
}

// The portal's own local-testing shortcut, accepted only on a local address.
function isLocalDevRequest(host, token) {
  return (
    token === LOCAL_DEV_TOKEN &&
    (host.startsWith('localhost:') ||
      host.startsWith('127.0.0.1:') ||
      host.startsWith('[::1]:') ||
      /^192\.168\.\d{1,3}\.\d{1,3}:/.test(host) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}:/.test(host))
  );
}

function bearerToken(req) {
  const header = req.headers.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function isAuthorized(req, env = process.env) {
  if (!passwordProtected(env)) return true;
  const token = bearerToken(req);
  const host = req.headers.get('host') || '';
  return isLocalDevRequest(host, token) || verifySessionToken(token, sessionSecret(env));
}

// A short-lived pass for one of the Pod's own functions to call another on
// the same site (the fine-tune's ready watcher), signed with the same secret
// as the portal's sign-in but with its own scope, so it can't be used to
// sign in and a sign-in token can't be used as it.
function createPass(scope, ttlMs, env = process.env, nowMs = Date.now()) {
  const secret = sessionSecret(env);
  if (!secret) return '';
  const payload = Buffer.from(JSON.stringify({ scope, iat: nowMs, exp: nowMs + ttlMs })).toString('base64url');
  return `${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('base64url')}`;
}

function verifyPass(token, scope, env = process.env, nowMs = Date.now()) {
  return verifySessionToken(String(token || ''), sessionSecret(env), nowMs, scope);
}

module.exports = { isAuthorized, passwordProtected, verifySessionToken, createPass, verifyPass };
