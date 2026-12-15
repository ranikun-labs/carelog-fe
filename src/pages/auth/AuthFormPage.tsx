import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';

import { useAuth } from '@/auth/AuthProvider';
import { AUTH_ERROR_KIND, type AuthCommandResult } from '@/auth/authTypes';
import { findSignupPasswordProblem, type SignupPasswordProblem } from '@/auth/signupPolicy';
import { Button, buttonVariants } from '@/components/ui/button';
import { buildAuthEntryPath, buildAuthLoginPath, buildAuthSignupPath } from '@/constants/routes';
import { useTranslation } from '@/i18n/I18nContext';
import type { MessageKey } from '@/i18n/dictionary';
import { cn } from '@/lib/utils';

export type AuthFormMode = 'login' | 'signup';

type ErrorField = 'account' | 'name' | 'email' | 'secret' | 'secretConfirmation' | 'form';

// Mirrors the registration contract: userId/email/name ≤255. The password rule lives in signupPolicy.
// Login accepts any identifier (email or a legacy account ID), so only the length is bounded here.
const ACCOUNT_MAX_LENGTH = 255;
const NAME_MAX_LENGTH = 255;
const EMAIL_MAX_LENGTH = 255;

const PASSWORD_PROBLEM_KEY = {
  length: 'auth.form.secretLength',
  characters: 'auth.form.secretCharacters',
  bytes: 'auth.form.secretBytes',
} as const satisfies Record<SignupPasswordProblem, MessageKey>;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// One class set for every text input. Name and email used to omit w-full/min-w-0 and the
// input-token border, which made them overflow a 375px card (see PR body for measurements).
const INPUT_CLASS =
  'border-input bg-surface text-text-primary focus-visible:outline-accent-primary min-h-11 w-full min-w-0 rounded-md border px-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2';

function resultMessageKey(result: AuthCommandResult, isSignup: boolean): MessageKey | null {
  if (result.ok) return null;
  const { kind, reason } = result.failure;
  if (isSignup) {
    if (reason === 'account-conflict') return 'auth.form.signupConflict';
    if (reason === 'invalid-registration') return 'auth.form.signupInvalid';
    if (reason === 'registered-login-required') return 'auth.form.signupRegisteredLoginRequired';
    if (kind === AUTH_ERROR_KIND.SERVER || kind === AUTH_ERROR_KIND.NETWORK) {
      return 'auth.form.signupUnavailable';
    }
    return 'auth.form.genericFailure';
  }
  return kind === AUTH_ERROR_KIND.UNAUTHORIZED
    ? 'auth.form.invalidCredentials'
    : 'auth.form.genericFailure';
}

export function AuthFormPage({ mode }: { mode: AuthFormMode }) {
  const { t } = useTranslation();
  const { login, signup } = useAuth();
  // Login identifier. Signup has no separate account field: the email is sent as the userId.
  const [account, setAccount] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [secret, setSecret] = useState('');
  const [secretConfirmation, setSecretConfirmation] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [showSecretConfirmation, setShowSecretConfirmation] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<ErrorField | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Values at the moment a 503 retry budget ran out. The same-content retry is offered only while they are unchanged.
  const [retrySnapshot, setRetrySnapshot] = useState<string | null>(null);
  const errorId = useId();
  const secretRuleId = useId();
  const errorRef = useRef<HTMLParagraphElement>(null);
  const isSignup = mode === 'signup';

  useEffect(() => {
    if (error) errorRef.current?.focus({ preventScroll: true });
  }, [error]);

  const currentValuesKey = () => JSON.stringify([account, name, email, secret, secretConfirmation]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await attempt();
  }

  async function attempt() {
    if (isSubmitting) return;
    setRetrySnapshot(null);
    const normalizedAccount = account.trim();
    if (!isSignup && !normalizedAccount) {
      setError(t('auth.form.accountRequired'));
      setErrorField('account');
      return;
    }
    if (!secret) {
      setError(t('auth.form.secretRequired'));
      setErrorField('secret');
      return;
    }

    let result: AuthCommandResult;
    if (isSignup) {
      const normalizedName = name.trim();
      const normalizedEmail = email.trim();
      if (!normalizedName || normalizedName.length > NAME_MAX_LENGTH) {
        setError(t('auth.form.nameRequired'));
        setErrorField('name');
        return;
      }
      if (normalizedEmail.length > EMAIL_MAX_LENGTH || !EMAIL_PATTERN.test(normalizedEmail)) {
        setError(t('auth.form.emailInvalid'));
        setErrorField('email');
        return;
      }
      const passwordProblem = findSignupPasswordProblem(secret);
      if (passwordProblem) {
        setError(t(PASSWORD_PROBLEM_KEY[passwordProblem]));
        setErrorField('secret');
        return;
      }
      if (secret !== secretConfirmation) {
        setError(t('auth.form.secretMismatch'));
        setErrorField('secretConfirmation');
        return;
      }
      setError(null);
      setErrorField(null);
      setIsSubmitting(true);
      result = await signup({
        account: normalizedEmail,
        name: normalizedName,
        email: normalizedEmail,
        secret,
      });
    } else {
      if (normalizedAccount.length > ACCOUNT_MAX_LENGTH) {
        setError(t('auth.form.accountTooLong'));
        setErrorField('account');
        return;
      }
      setError(null);
      setErrorField(null);
      setIsSubmitting(true);
      result = await login({ account: normalizedAccount, secret });
    }
    setIsSubmitting(false);
    const messageKey = resultMessageKey(result, isSignup);
    if (messageKey) {
      setError(t(messageKey));
      setErrorField('form');
    }
    if (isSignup && !result.ok && result.failure.reason === 'registration-retry-exhausted') {
      setRetrySnapshot(currentValuesKey());
    }
  }

  const secretDescribedBy =
    [isSignup ? secretRuleId : undefined, errorField === 'secret' ? errorId : undefined]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <section data-auth-form-mode={mode} className="grid grid-cols-1 gap-6">
      <div className="grid grid-cols-1 gap-2">
        <Link
          to={buildAuthEntryPath()}
          className={cn(buttonVariants({ variant: 'text', size: 'sm' }), 'w-fit px-0')}
        >
          ← {t('auth.form.back')}
        </Link>
        <h1 className="text-text-primary text-3xl font-bold tracking-tight">
          {isSignup ? t('auth.form.signupTitle') : t('auth.form.loginTitle')}
        </h1>
        <p className="text-text-secondary leading-7">
          {isSignup ? t('auth.form.signupDescription') : t('auth.form.loginDescription')}
        </p>
      </div>

      <form
        data-auth-form
        aria-busy={isSubmitting}
        aria-describedby={error && errorField === 'form' ? errorId : undefined}
        onSubmit={(event) => void submit(event)}
        className="border-border-default bg-surface grid min-w-0 grid-cols-1 gap-5 rounded-xl border p-5 sm:p-6"
      >
        {isSignup ? (
          <>
            <div className="grid min-w-0 grid-cols-1 gap-2">
              <label htmlFor="signup-name" className="text-sm font-semibold">
                {t('auth.form.name')}
              </label>
              <input
                id="signup-name"
                name="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="name"
                required
                data-auth-field="name"
                aria-invalid={errorField === 'name' ? true : undefined}
                aria-describedby={errorField === 'name' ? errorId : undefined}
                className={INPUT_CLASS}
              />
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-2">
              <label htmlFor="signup-email" className="text-sm font-semibold">
                {t('auth.form.email')}
              </label>
              <input
                id="signup-email"
                name="email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                required
                data-auth-field="email"
                aria-invalid={errorField === 'email' ? true : undefined}
                aria-describedby={errorField === 'email' ? errorId : undefined}
                className={INPUT_CLASS}
              />
            </div>
          </>
        ) : (
          <div className="grid min-w-0 grid-cols-1 gap-2">
            <label htmlFor="login-account" className="text-sm font-semibold">
              {t('auth.form.email')}
            </label>
            {/* type="text": existing accounts may use a non-email ID, so the format is not enforced. */}
            <input
              id="login-account"
              name="account"
              type="text"
              inputMode="email"
              data-auth-field="account"
              value={account}
              onChange={(event) => setAccount(event.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              aria-invalid={errorField === 'account' ? true : undefined}
              aria-describedby={errorField === 'account' ? errorId : undefined}
              className={INPUT_CLASS}
            />
          </div>
        )}

        <div className="grid min-w-0 grid-cols-1 gap-2">
          <label htmlFor={`${mode}-secret`} className="text-sm font-semibold">
            {t('auth.form.secret')}
          </label>
          <div className="relative min-w-0">
            <input
              id={`${mode}-secret`}
              name="secret"
              type={showSecret ? 'text' : 'password'}
              data-auth-field="secret"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              required
              aria-invalid={errorField === 'secret' ? true : undefined}
              aria-describedby={secretDescribedBy}
              className={cn(INPUT_CLASS, 'pr-16')}
            />
            <ShowToggle
              label={t('auth.form.showSecret')}
              pressed={showSecret}
              actionText={t('auth.form.showSecretAction')}
              onToggle={() => setShowSecret((value) => !value)}
            />
          </div>
          {isSignup ? (
            <p id={secretRuleId} className="text-text-secondary text-sm leading-6">
              {t('auth.form.secretRule')}
            </p>
          ) : null}
        </div>
        {isSignup ? (
          <div className="grid min-w-0 grid-cols-1 gap-2">
            <label htmlFor="signup-secret-confirmation" className="text-sm font-semibold">
              {t('auth.form.secretConfirmation')}
            </label>
            <div className="relative min-w-0">
              <input
                id="signup-secret-confirmation"
                name="secretConfirmation"
                type={showSecretConfirmation ? 'text' : 'password'}
                data-auth-field="secretConfirmation"
                value={secretConfirmation}
                onChange={(event) => setSecretConfirmation(event.target.value)}
                autoComplete="new-password"
                required
                aria-invalid={errorField === 'secretConfirmation' ? true : undefined}
                aria-describedby={errorField === 'secretConfirmation' ? errorId : undefined}
                className={cn(INPUT_CLASS, 'pr-16')}
              />
              <ShowToggle
                label={t('auth.form.showSecretConfirmation')}
                pressed={showSecretConfirmation}
                actionText={t('auth.form.showSecretAction')}
                onToggle={() => setShowSecretConfirmation((value) => !value)}
              />
            </div>
          </div>
        ) : null}

        {retrySnapshot !== null ? (
          <div data-auth-retry className="grid gap-3">
            <p className="text-text-secondary text-sm">
              {retrySnapshot === currentValuesKey()
                ? t('auth.form.retrySameWarning')
                : t('auth.form.retryNewRequestWarning')}
            </p>
            {retrySnapshot === currentValuesKey() ? (
              <Button
                type="button"
                variant="outline"
                data-auth-retry-same
                disabled={isSubmitting}
                onClick={() => void attempt()}
                className="w-full"
              >
                {t('auth.form.retrySameAction')}
              </Button>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p
            id={errorId}
            ref={errorRef}
            tabIndex={-1}
            role="alert"
            aria-live="assertive"
            className="text-warning text-sm font-semibold outline-none"
          >
            {error}
          </p>
        ) : null}

        <Button type="submit" disabled={isSubmitting} aria-busy={isSubmitting} className="w-full">
          {isSubmitting
            ? t('auth.form.submitting')
            : isSignup
              ? t('auth.form.signupAction')
              : t('auth.form.loginAction')}
        </Button>
      </form>

      <p className="text-text-secondary text-center text-sm">
        {isSignup ? t('auth.form.haveAccount') : t('auth.form.needAccount')}{' '}
        <Link
          to={isSignup ? buildAuthLoginPath() : buildAuthSignupPath()}
          className="text-accent-primary-deep inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-1 font-semibold underline underline-offset-4"
        >
          {isSignup ? t('auth.form.loginLink') : t('auth.form.signupLink')}
        </Link>
      </p>
    </section>
  );
}

// Show/hide toggle for a password field. aria-label stays constant and aria-pressed carries the state.
function ShowToggle({
  label,
  pressed,
  actionText,
  onToggle,
}: {
  label: string;
  pressed: boolean;
  actionText: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onToggle}
      className="text-accent-primary-deep focus-visible:outline-accent-primary absolute inset-y-0 right-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 text-sm font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {actionText}
    </button>
  );
}
