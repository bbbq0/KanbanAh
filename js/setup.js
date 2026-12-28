// Guided OneDrive setup, shown in Settings until this device is connected.
import * as od from './onedrive.js';
import { platform as host } from './host.js';
import { h, field, toast } from './ui.js';

const REGISTER = 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade';
const NAME = 'KanbanAh';
const VALID_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const link = (url, text, cls) => h('a', { href: url, target: '_blank', rel: 'noopener', class: cls }, text);
const button = (text, onclick, cls) => h('button', { type: 'button', class: cls, onclick }, text);

/** A value to paste elsewhere, with a Copy button. */
export function copyRow(label, value) {
  const code = h('code', null, value);
  const btn = button('Copy', async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
    } catch {
      getSelection().selectAllChildren(code);
      toast('Could not copy. The text is selected, so you can copy it yourself.');
    }
  });
  btn.setAttribute('aria-label', `Copy ${label}`);
  return h('div', { class: 'copy-row' }, h('span', null, label), code, btn);
}
const chooseRow = (label, value) => h('div', { class: 'copy-row' }, h('span', null, label), h('strong', null, value));

/** signIn: starts the sign-in, rejects on failure. onDone: called once connected. */
export function setupView({ signIn, onDone }) {
  const root = h('section', { class: 'setup', 'aria-label': 'OneDrive setup' });
  const address = { windows: 'http://localhost', ios: 'kanbanah://auth', web: od.redirectUri() }[host];
  const platform = host === 'web' ? 'Single-page application (SPA)' : 'Public client/native (mobile & desktop)';
  const existing = host === 'web' ? 'Single-page application' : 'Mobile and desktop applications';
  let attempt = 0;

  const show = (step, title, ...content) => {
    root.replaceChildren(h('p', { class: 'muted' }, `Step ${step} of 3`), h('h4', { tabindex: -1 }, title), ...content.flat().filter(Boolean));
  };

  function register() {
    show(1, 'Register the app with Microsoft', [
      h('p', null, 'Microsoft needs to know this app before it can use your OneDrive. You do this once, for free, with the Microsoft account that has your OneDrive.'),
      h('div', { class: 'row' }, link(REGISTER, 'Open Microsoft\'s page', 'button primary')),
      h('p', null, 'Choose ', h('strong', null, 'New registration'), ' and fill in:'),
      copyRow('Name', NAME),
      chooseRow('Supported account types', 'Personal Microsoft accounts only'),
      chooseRow('Redirect URI, platform', platform),
      copyRow('Redirect URI, address', address),
      h('p', null, 'Then choose ', h('strong', null, 'Register'), '.'),
      h('details', { open: host !== 'windows' }, h('summary', null, 'Already registered it, or set up another device?'),
        h('p', null, 'Do not register again. Open the existing registration, go to ', h('strong', null, 'Authentication'),
          ', add a redirect URI for ', h('strong', null, existing), ', and use the address above.')),
      h('details', null, h('summary', null, 'New registration is not available?'),
        h('p', null, 'Microsoft requires registrations to belong to a directory, which many personal accounts do not have yet. Signing up for a free Azure account normally creates one. Microsoft may ask for a phone number and a payment card to verify you.')),
      h('div', { class: 'row' }, button('Next', enterId, 'primary')),
    ]);
  }

  function enterId() {
    const input = h('input', {
      value: od.clientId(), placeholder: '00000000-0000-0000-0000-000000000000', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); next(); } },
    });
    const problem = h('p', { class: 'problem', role: 'alert' });
    const next = () => {
      const id = input.value.trim();
      if (!VALID_ID.test(id)) {
        problem.textContent = id ? 'That does not look like a client ID. It has 36 characters: letters a to f, digits and dashes.' : 'Paste the client ID first.';
        return input.focus();
      }
      od.setClientId(id);
      connect();
    };
    show(2, 'Paste the client ID', [
      h('p', null, 'After registering, Microsoft shows an overview page. Copy the ', h('strong', null, 'Application (client) ID'), ', not the object ID or directory ID.'),
      field('Application (client) ID', input, 'This is not a password. You do not need a client secret.'),
      problem,
      h('div', { class: 'row' }, button('Next', next, 'primary'), button('Back', register)),
    ]);
    input.focus();
  }

  function connect(error = '') {
    const mine = attempt;
    const go = async () => {
      const current = ++attempt;
      show(3, 'Finish in your browser', [
        h('p', null, {
          windows: 'Sign in on the page that just opened and accept the request. This window continues by itself.',
          ios: 'Sign in on the page that opens and accept the request.',
          web: 'Opening Microsoft\'s sign-in…',
        }[host]),
        h('div', { class: 'row' }, button('Start again', go), button('Back', () => { attempt++; connect(); })),
        help(),
      ]);
      try {
        await signIn();
        if (current === attempt) onDone();
      } catch (e) {
        // An attempt replaced by a newer one must not cover it up.
        if (current === attempt) connect(e.message);
      }
    };
    show(3, 'Connect to OneDrive', [
      error && h('p', { class: 'problem', role: 'alert' }, error),
      h('p', null, 'Sign in and accept two requests: the app\'s own OneDrive folder, and your Microsoft To Do tasks. It cannot see your other files, and it changes a task only to note that it was added, or when you finish or reopen its card.'),
      h('div', { class: 'row' }, button('Connect OneDrive', go, 'primary'), !od.isBuiltInId() && button('Back', enterId)),
      (error || mine > 0) && help(),
    ]);
  }

  const help = () => h('details', null, h('summary', null, 'Microsoft shows an error?'),
    h('p', null, h('strong', null, 'It mentions redirect_uri: '), 'the address is missing from the registration. Under Authentication, add this one for ', existing, ':'),
    copyRow('Address', address),
    h('p', null, h('strong', null, 'It says the app is not enabled for consumers, or does not exist: '), 'check the client ID, and that the registration allows personal Microsoft accounts.'));

  if (od.clientId()) connect(); else register();
  return root;
}
