import { useState, type FormEvent } from 'react';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { errorMessage } from './api';
import { accountChanged, authRequest, type CurrentUser } from './session';
import { notify, Toaster } from './toast';
import { useTitle } from './use-title';
import './account.css';

async function signUp(name: string) {
  const options = await authRequest('register/options', { name });
  const response = await startRegistration({ optionsJSON: await options.json() });
  await authRequest('register/verify', { response });
}

async function assertPasskey(path: 'login' | 'delete' | 'passkey') {
  const options = await authRequest(path + '/options');
  return startAuthentication({ optionsJSON: await options.json() });
}

function useAccountAction() {
  const [busy, setBusy] = useState(false);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return { busy, run };
}

export function Welcome({ demos = [] }: { demos?: string[] }) {
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState('');
  const { busy, run } = useAccountAction();
  useTitle(registering ? 'Create an account' : undefined);
  const enter = (signIn: () => Promise<unknown>) => void run(async () => {
    await signIn();
    accountChanged();
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    enter(() => signUp(name));
  };

  return <>
    <header className="welcome-bar">
      <a href="/" className="wordmark" aria-label="Backlogged home"><span>backlog</span><span className="wordmark-ged">ged</span></a>
    </header>
    <main className="welcome" id="main-content">
      <img className="welcome-icon" src="/backlogged.svg" alt="" width="90" height="90" />
      {registering ? <>
        <h1>Create an account</h1>
        <p>Pick a name for your shelf. You’ll use a passkey to sign in.</p>
        <form className="signup" onSubmit={submit}>
          <label htmlFor="account-name">Account name</label>
          <input id="account-name" autoFocus autoComplete="username" autoCapitalize="none" spellCheck={false}
            required minLength={3} maxLength={32} placeholder="e.g. moss-save" value={name} onChange={event => setName(event.target.value)} />
          <small>3–32 letters, digits, dots, dashes or underscores. Start with a letter or digit.</small>
          <div className="account-actions">
            <button type="submit" className="press-button primary-button" disabled={busy}>Create passkey</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => setRegistering(false)}>Back</button>
          </div>
        </form>
      </> : <>
        <h1>Your games, on one shelf.</h1>
        <p>Keep track of what you’ve played, rate what you loved, and find your next game from your own taste.</p>
        <div className="account-actions">
          <button type="button" className="press-button primary-button" disabled={busy}
            onClick={() => setRegistering(true)}>Create an account</button>
          <button type="button" className="press-button" disabled={busy} onClick={() => enter(async () => {
            const response = await assertPasskey('login');
            await authRequest('login/verify', { response });
          })}>Sign in with a passkey</button>
        </div>
        {!!demos.length && <section className="demo-shelves" aria-label="Demo shelves">
          <h2>Try a demo shelf</h2>
          <div className="account-actions">
            {demos.map(demo => <button key={demo} type="button" className="press-button" disabled={busy}
              onClick={() => enter(() => authRequest('demo', { name: demo }))}>{demo}</button>)}
          </div>
        </section>}
      </>}
    </main>
    <Toaster />
  </>;
}

export function Account({ user }: { user: CurrentUser }) {
  useTitle('Account');
  const { busy, run } = useAccountAction();
  const [hasKey, setHasKey] = useState(Boolean(user.agentKey));
  const [key, setKey] = useState('');
  const [confirming, setConfirming] = useState(false);

  return <main className="account-page" id="main-content">
    <h1>Account</h1>
    <p>Signed in as <strong>{user.name}</strong>.</p>
    <div className="account-actions">
      <button type="button" className="press-button" disabled={busy} onClick={() => void run(async () => {
        await authRequest('logout');
        accountChanged();
      })}>Sign out</button>
      {user.passkey && <button type="button" className="press-button" disabled={busy} onClick={() => void run(async () => {
        const response = await assertPasskey('passkey');
        const options = await authRequest('passkey/authorize', { response });
        const newPasskey = await startRegistration({ optionsJSON: await options.json() });
        await authRequest('passkey/verify', { response: newPasskey });
        notify.info('Passkey added.');
      })}>Add a passkey</button>}
    </div>

    <section>
      <h2>Your data</h2>
      <p>Download your shelf, ratings, notes, tags, Compare votes and recommendation history.</p>
      <button type="button" className="press-button" disabled={busy} onClick={() => void run(async () => {
        const response = await authRequest('export');
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = 'backlogged-export.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      })}>Export my data</button>
    </section>

    {user.agentKey !== undefined && <section>
      <h2>Agent key</h2>
      <p>An agent with this key can read and change your library. Share it only with an agent you trust.</p>
      <div className="account-actions">
        <button type="button" className="press-button" disabled={busy} onClick={() => void run(async () => {
          const result = await authRequest('agent/create');
          const data = await result.json();
          if (typeof data?.key !== 'string') throw new Error('The server didn’t return a key.');
          setKey(data.key);
          setHasKey(true);
        })}>{hasKey ? 'Replace agent key' : 'Create agent key'}</button>
        {hasKey && <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
          await authRequest('agent/revoke');
          setKey('');
          setHasKey(false);
          notify.info('Agent key revoked.');
        })}>Revoke agent key</button>}
      </div>
      {key && <div className="account-token">
        <label htmlFor="agent-token">Copy this key now. It’s shown once.</label>
        <input id="agent-token" readOnly value={key} onFocus={event => event.currentTarget.select()} />
        <a href="/setup">Agent setup instructions</a>
      </div>}
    </section>}

    {user.passkey && <section>
      <h2>Delete account</h2>
      <p>This erases your account and its library, votes and history. You’ll confirm with a passkey.</p>
      {confirming ? <div className="account-actions">
        <button type="button" className="press-button danger-button" disabled={busy} onClick={() => void run(async () => {
          const response = await assertPasskey('delete');
          await authRequest('delete/verify', { response });
          accountChanged();
        })}>Permanently delete my account</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      </div> : <button type="button" className="press-button" onClick={() => setConfirming(true)}>Delete my account</button>}
    </section>}
    <footer><a href="https://www.igdb.com/">Game data by IGDB</a></footer>
  </main>;
}
