import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import {
  SignupError,
  type SignupInfo,
  type SignupMade,
  type SignupMe,
  signupApi,
  slugFromName,
  whySignupFailed,
} from './signup-api';

/**
 * The page the sign-up host serves, in place of the app: sign in, name your organisation, choose an
 * address, and get a tenant of your own. It shows nothing of any tenant's work.
 */

type Availability =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'ok' }
  | { state: 'no'; words: string };

const SLUG_CHECK_MS = 400;

function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} - Rangefinder`;
  }, [title]);
}

export function SignupApp() {
  usePageTitle('Make your organisation a home');
  const [info, setInfo] = useState<SignupInfo | null>(null);
  const [me, setMe] = useState<SignupMe | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [problem, setProblem] = useState('');
  const [made, setMade] = useState<SignupMade | null>(null);

  useEffect(() => {
    let current = true;
    (async () => {
      try {
        const about = await signupApi.info();
        if (!current) return;
        setInfo(about);
        try {
          const mine = await signupApi.me();
          if (current) setMe(mine);
        } catch (error) {
          if (!current) return;
          if (error instanceof SignupError && error.status === 401) setSignedOut(true);
          else setProblem(`Your details could not be read. ${whySignupFailed(error)}`);
        }
      } catch (error) {
        if (current) setProblem(`This page could not start. ${whySignupFailed(error)}`);
      }
    })();
    return () => {
      current = false;
    };
  }, []);

  if (problem) {
    return (
      <main className="page" id="main">
        <h1>Make your organisation a home</h1>
        <p className="field-error" role="alert">
          {problem}
        </p>
      </main>
    );
  }
  if (!info) {
    return (
      <main className="page" id="main">
        <h1>Make your organisation a home</h1>
        <p className="muted" role="status">
          Loading
        </p>
      </main>
    );
  }
  if (signedOut || !me) {
    const back = encodeURIComponent('/');
    return (
      <main className="page" id="main">
        <h1>Make your organisation a home</h1>
        <p>Rangefinder gives your organisation its own private place, with its own address.</p>
        {signedOut ? (
          info.signIn ? (
            <p>
              <a className="button" href={`/auth/login?returnTo=${back}`}>
                Sign in to begin
              </a>
            </p>
          ) : (
            <p className="muted">Sign in through your organisation's sign-in, then reload this page.</p>
          )
        ) : (
          <p className="muted" role="status">
            Loading
          </p>
        )}
        <HowItWorks info={info} />
      </main>
    );
  }
  return (
    <main className="page" id="main">
      <h1>Make your organisation a home</h1>
      <p>
        Signed in as <strong>{me.user.email}</strong>.
        {me.signOut && (
          <>
            {' '}
            <button
              type="button"
              className="button"
              onClick={() => void signupApi.signOut().then(() => window.location.reload())}
            >
              Sign out
            </button>
          </>
        )}
      </p>
      {made ? (
        <Made made={made} />
      ) : (
        <>
          <YourTenants tenants={me.tenants} />
          <SignupForm
            info={info}
            me={me}
            onMade={(result) => {
              setMade(result);
              signupApi.me().then(setMe, () => undefined);
            }}
            onStale={() => signupApi.me().then(setMe, () => undefined)}
          />
          <HowItWorks info={info} />
        </>
      )}
    </main>
  );
}

function HowItWorks({ info }: { info: SignupInfo }) {
  return (
    <section aria-labelledby="how-heading">
      <h2 id="how-heading">How it works</h2>
      <ul>
        <li>You choose a name and an address. The address ends with .{info.baseDomain}.</li>
        <li>You become the first admin of the new place, and add the people who may sign in.</li>
        {info.mode === 'approval' && (
          <li>A platform administrator approves each new place before anyone can use it.</li>
        )}
        {info.mode === 'invite' && <li>You need an invitation code to make one.</li>}
      </ul>
    </section>
  );
}

function YourTenants({ tenants }: { tenants: SignupMe['tenants'] }) {
  if (tenants.length === 0) return null;
  return (
    <section aria-labelledby="yours-heading">
      <h2 id="yours-heading">Your organisations</h2>
      <ul>
        {tenants.map((one) => (
          <li key={one.id}>
            {one.status === 'active' ? <a href={one.url}>{one.name}</a> : one.name} ({one.host}):{' '}
            {one.status === 'active' ? 'ready' : 'waiting for a platform administrator to approve it'}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Made({ made }: { made: SignupMade }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <section aria-labelledby="made-heading">
      <h2 id="made-heading" tabIndex={-1} ref={headingRef}>
        {made.tenant.status === 'pending' ? 'Asked for, waiting for approval' : 'Your organisation is ready'}
      </h2>
      {made.tenant.status === 'pending' ? (
        <p role="status">
          {made.tenant.name} will be at <strong>{made.tenant.host}</strong> once a platform administrator
          approves it. Come back to this page to see where it stands.
        </p>
      ) : (
        <p role="status">
          {made.tenant.name} is at <strong>{made.tenant.host}</strong>, and you are its first admin.{' '}
          <a className="button" href={made.url}>
            Go to your organisation
          </a>
        </p>
      )}
    </section>
  );
}

function SignupForm({
  info,
  me,
  onMade,
  onStale,
}: {
  info: SignupInfo;
  me: SignupMe;
  onMade: (made: SignupMade) => void;
  onStale: () => void;
}) {
  const ids = { name: useId(), slug: useId(), invite: useId(), slugNote: useId() };
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [touched, setTouched] = useState(false);
  const [invite, setInvite] = useState('');
  const [avail, setAvail] = useState<Availability>({ state: 'idle' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [refused, setRefused] = useState('');
  const [busy, setBusy] = useState(false);

  // Until the person types an address themselves, offer one made from the name.
  const onName = (value: string) => {
    setName(value);
    if (!touched) setSlug(slugFromName(value));
  };

  // Ask whether the address is free, a moment after typing stops. The answer is only yes or no.
  useEffect(() => {
    if (slug === '') {
      setAvail({ state: 'idle' });
      return;
    }
    let current = true;
    setAvail({ state: 'checking' });
    const timer = setTimeout(() => {
      signupApi.slug(slug).then(
        (answer) => {
          if (!current) return;
          if (answer.available) setAvail({ state: 'ok' });
          else {
            setAvail({
              state: 'no',
              words:
                answer.reason === 'invalid' && answer.message
                  ? answer.message
                  : 'That address is not available. Choose another.',
            });
          }
        },
        (error: unknown) => {
          if (current)
            setAvail({ state: 'no', words: `The address could not be checked. ${whySignupFailed(error)}` });
        },
      );
    }, SLUG_CHECK_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [slug]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (name.trim() === '') found.name = 'Give the name of your organisation.';
    if (slug === '') found.slug = 'Choose an address.';
    else if (avail.state === 'no') found.slug = avail.words;
    if (info.inviteNeeded && invite.trim() === '') found.invite = 'Enter your invitation code.';
    setErrors(found);
    setRefused('');
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      onMade(
        await signupApi.signUp(me.csrf, {
          name: name.trim(),
          slug,
          ...(info.inviteNeeded ? { inviteCode: invite.trim() } : {}),
        }),
      );
    } catch (error) {
      if (error instanceof SignupError && error.code === 'csrf') onStale();
      setRefused(whySignupFailed(error));
    } finally {
      setBusy(false);
    }
  };

  const slugNote =
    avail.state === 'checking'
      ? 'Checking the address'
      : avail.state === 'ok'
        ? 'That address is free.'
        : avail.state === 'no'
          ? avail.words
          : '';

  return (
    <section aria-labelledby="new-heading">
      <h2 id="new-heading">Make a new organisation</h2>
      <form onSubmit={submit} noValidate>
        <div className="setting-field">
          <label htmlFor={ids.name}>Name of your organisation</label>
          <input
            id={ids.name}
            type="text"
            value={name}
            maxLength={100}
            autoComplete="organization"
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={errors.name ? `${ids.name}-error` : undefined}
            onChange={(event) => onName(event.target.value)}
          />
          {errors.name && (
            <p className="field-error" id={`${ids.name}-error`} role="alert">
              {errors.name}
            </p>
          )}
        </div>
        <div className="setting-field">
          <label htmlFor={ids.slug}>Address</label>
          <p className="muted" id={ids.slugNote}>
            Lower case letters, digits and hyphens, 3 to 40 characters. It becomes {slug || 'your-address'}.
            {info.baseDomain}
          </p>
          <input
            id={ids.slug}
            type="text"
            value={slug}
            maxLength={40}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={errors.slug || avail.state === 'no' ? true : undefined}
            aria-describedby={`${ids.slugNote} ${ids.slug}-status`}
            onChange={(event) => {
              setTouched(true);
              setSlug(event.target.value.toLowerCase());
            }}
          />
          <p
            id={`${ids.slug}-status`}
            role="status"
            className={avail.state === 'no' ? 'field-error' : 'muted'}
          >
            {slugNote}
          </p>
          {errors.slug && avail.state !== 'no' && (
            <p className="field-error" role="alert">
              {errors.slug}
            </p>
          )}
        </div>
        {info.inviteNeeded && (
          <div className="setting-field">
            <label htmlFor={ids.invite}>Invitation code</label>
            <input
              id={ids.invite}
              type="password"
              value={invite}
              autoComplete="off"
              aria-invalid={errors.invite ? true : undefined}
              aria-describedby={errors.invite ? `${ids.invite}-error` : undefined}
              onChange={(event) => setInvite(event.target.value)}
            />
            {errors.invite && (
              <p className="field-error" id={`${ids.invite}-error`} role="alert">
                {errors.invite}
              </p>
            )}
          </div>
        )}
        {refused && (
          <p className="field-error" role="alert">
            {refused}
          </p>
        )}
        <button type="submit" className="button" aria-disabled={busy}>
          {info.mode === 'approval' ? 'Ask for it' : 'Make it'}
        </button>
      </form>
    </section>
  );
}
