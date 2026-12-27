// Personal OneDrive sync. Signs in with OAuth 2.0 + PKCE (no server, no secret)
// and only requests the app's own folder (OneDrive > Apps > <app registration name>)
// and Microsoft To Do, see todo.js.
import { CLIENT_ID } from './config.js';
import { parseDoc, serialize } from './model.js';
import { isNative, call } from './host.js';

const AUTH = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const FILE = 'https://graph.microsoft.com/v1.0/me/drive/special/approot:/kanban-data.json';
const SCOPE = 'openid profile offline_access Files.ReadWrite.AppFolder Tasks.ReadWrite';

export class SignInNeeded extends Error {}

const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => (v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)));

export const isBuiltInId = () => !!CLIENT_ID;
export const clientId = () => CLIENT_ID || read('ks.clientId') || '';
export const setClientId = id => write('ks.clientId', id.trim() || null);
export const redirectUri = () => new URL('./', location.href.split(/[?#]/)[0]).href;
export const account = () => read('ks.account');

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

/** Leaves the page for Microsoft's sign-in. silent: return at once if it would need typing. */
export async function signIn({ silent = false } = {}) {
  if (isNative) {
    // The native app signs in outside this page and keeps the result.
    write('ks.account', { name: await call('signIn', { clientId: clientId() }) });
    write('ks.etag', null);
    return true;
  }
  const verifier = random(), state = random();
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  write('ks.login', { verifier, state, silent });
  const q = new URLSearchParams({
    client_id: clientId(), response_type: 'code', response_mode: 'fragment', redirect_uri: redirectUri(),
    scope: SCOPE, state, code_challenge: challenge, code_challenge_method: 'S256',
    prompt: silent ? 'none' : 'select_account',
  });
  const name = account()?.name;
  if (silent && name) q.set('login_hint', name);
  location.assign(`${AUTH}/authorize?${q}`);
}

/** Finish a sign-in if Microsoft just sent us back. Returns true if signed in. */
export async function handleRedirect() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.has('state') || !(p.has('code') || p.has('error'))) return false;
  history.replaceState(null, '', location.pathname + location.search);
  const login = read('ks.login');
  write('ks.login', null);
  if (!login || login.state !== p.get('state')) throw new Error('Sign-in was interrupted. Please try again.');
  if (p.has('error')) {
    if (login.silent || p.get('error') === 'access_denied') return false;
    throw new Error(p.get('error_description') || p.get('error'));
  }
  await requestToken({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: redirectUri(), code_verifier: login.verifier });
  write('ks.etag', null);
  return true;
}

export function signOut() {
  if (isNative) call('signOut').catch(console.error);
  for (const k of ['ks.tokens', 'ks.account', 'ks.etag', 'ks.login']) write(k, null);
}

async function requestToken(params) {
  const res = await fetch(`${AUTH}/token`, {
    method: 'POST', body: new URLSearchParams({ client_id: clientId(), scope: SCOPE, ...params }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (['invalid_grant', 'interaction_required', 'login_required'].includes(body.error)) {
      write('ks.tokens', null);
      throw new SignInNeeded('Please sign in to OneDrive again.');
    }
    throw new Error(body.error_description?.split('\n')[0] || `Microsoft sign-in failed (${res.status}).`);
  }
  write('ks.tokens', {
    access: body.access_token,
    refresh: body.refresh_token ?? read('ks.tokens')?.refresh,
    expires: Date.now() + (body.expires_in - 120) * 1000,
  });
  if (body.id_token) {
    const raw = atob(body.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'));
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0))));
    write('ks.account', { name: claims.preferred_username || claims.name || 'Microsoft account' });
  } else if (!account()) write('ks.account', { name: 'Microsoft account' });
  return body.access_token;
}

let rejected = null; // a token OneDrive refused, so the native app renews it
async function accessToken() {
  if (isNative) {
    try {
      return await call('token', { rejected });
    } catch (e) {
      throw e.code === 'signin' ? new SignInNeeded(e.message) : e;
    }
  }
  const t = read('ks.tokens');
  if (t?.expires > Date.now()) return t.access;
  if (!t?.refresh) throw new SignInNeeded('Please sign in to OneDrive again.');
  return requestToken({ grant_type: 'refresh_token', refresh_token: t.refresh });
}

export async function graph(url, opts = {}) {
  const token = await accessToken();
  const res = await fetch(url, {
    cache: 'no-store', ...opts,
    headers: { ...opts.headers, Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    // Force a refresh on the next attempt.
    rejected = token;
    const t = read('ks.tokens');
    if (t) write('ks.tokens', { ...t, expires: 0 });
  }
  return res;
}

export const fail = async (res, what) => {
  const body = await res.json().catch(() => null);
  return new Error(`${what} (${res.status}${body?.error?.message ? `: ${body.error.message}` : ''}).`);
};

/** The three file operations sync needs. Tests substitute an in-memory version. */
export const drive = {
  async info() {
    const res = await graph(FILE);
    if (res.status === 404) return null;
    if (!res.ok) throw await fail(res, 'Could not reach OneDrive');
    const item = await res.json();
    return { eTag: item.eTag, url: item['@microsoft.graph.downloadUrl'] };
  },
  async download(info) {
    // The download URL is pre-authorised and must not get our token.
    const res = info.url ? await fetch(info.url, { cache: 'no-store' }) : await graph(`${FILE}:/content`);
    if (!res.ok) throw await fail(res, 'Could not download from OneDrive');
    return res.text();
  },
  /** Returns the new eTag, or null if another device wrote first. */
  async upload(text, eTag) {
    const res = await graph(`${FILE}:/content${eTag ? '' : '?@microsoft.graph.conflictBehavior=fail'}`, {
      method: 'PUT', body: text,
      headers: { 'Content-Type': 'application/json', ...(eTag && { 'If-Match': eTag }) },
    });
    if (res.status === 409 || res.status === 412) return null;
    if (!res.ok) throw await fail(res, 'Could not save to OneDrive');
    return (await res.json()).eTag;
  },
};

const locked = fn => (navigator.locks ? navigator.locks.request('kanban-sync', fn) : fn());

/**
 * Download, merge, and upload only if OneDrive is missing something. Every
 * device keeps a full copy, so even a lost upload is repaired on its next sync.
 */
export const sync = (store, api = drive) => locked(async () => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = store.pendingToken();
    await store.reload();
    const info = await api.info();
    if (info && !token && info.eTag === read('ks.etag')) return;
    let eTag = info?.eTag;
    const behind = info ? await store.mergeRemote(parseDoc(await api.download(info))) : true;
    if (behind) {
      eTag = await api.upload(serialize(store.recs), eTag);
      if (!eTag) {
        await new Promise(r => setTimeout(r, 200 + Math.random() * 600));
        continue;
      }
    }
    write('ks.etag', eTag);
    store.clearPending(token);
    return;
  }
  throw new Error('OneDrive is busy. Will try again shortly.');
});
