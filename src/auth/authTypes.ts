export const AUTH_STATE = {
  BOOTSTRAPPING: 'BOOTSTRAPPING',
  ANONYMOUS: 'ANONYMOUS',
  AUTHENTICATED: 'AUTHENTICATED',
  RECOVERING: 'RECOVERING',
  ERROR: 'ERROR',
} as const;

export type AuthStatus = (typeof AUTH_STATE)[keyof typeof AUTH_STATE];

export const AUTH_ERROR_KIND = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  SERVER: 'SERVER',
  NETWORK: 'NETWORK',
  UNKNOWN: 'UNKNOWN',
} as const;

export type AuthErrorKind = (typeof AUTH_ERROR_KIND)[keyof typeof AUTH_ERROR_KIND];

/**
 * Signup-specific outcomes the form can word precisely. Kinds stay the shared
 * vocabulary; the reason only refines copy for the signup form.
 */
export type AuthFailureReason =
  | 'account-conflict'
  | 'invalid-registration'
  | 'registered-login-required'
  | 'registration-retry-exhausted';

export interface AuthFailure {
  kind: AuthErrorKind;
  reason?: AuthFailureReason;
}

export type AuthState =
  | { status: typeof AUTH_STATE.BOOTSTRAPPING }
  | { status: typeof AUTH_STATE.ANONYMOUS }
  | { status: typeof AUTH_STATE.AUTHENTICATED }
  | { status: typeof AUTH_STATE.RECOVERING; attempt: number }
  | { status: typeof AUTH_STATE.ERROR; error: AuthFailure };

/** Product-form credentials; the Carelog adapter maps these to userId/password. */
export interface AuthCredentialFixture {
  account: string;
  secret: string;
}

export interface AuthSignupFixture extends AuthCredentialFixture {
  name: string;
  email: string;
}

export type AuthBootstrapResult =
  | { status: 'authenticated' }
  | { status: 'anonymous' }
  | { status: 'recoverable'; failure: AuthFailure }
  | { status: 'error'; failure: AuthFailure };

export type AuthCommandResult = { ok: true } | { ok: false; failure: AuthFailure };

/**
 * `revoked`: the server confirmed the logout, or there was no session to end.
 * `local_only`: the local session is cleared but the server logout was not
 * confirmed, so a session may still exist on the server (the user is told).
 */
export type AuthLogoutResult = { status: 'revoked' } | { status: 'local_only' };

export interface AuthPort {
  bootstrapSession: () => Promise<AuthBootstrapResult>;
  login: (input: AuthCredentialFixture) => Promise<AuthCommandResult>;
  cancelPendingLogin?: () => void;
  signup: (input: AuthSignupFixture) => Promise<AuthCommandResult>;
  logout: () => Promise<AuthLogoutResult>;
  recoverSession: () => Promise<AuthCommandResult>;
}

export interface AuthTestControl {
  reportFailure: (kind: AuthErrorKind, retryable?: boolean) => void;
  retryBootstrap: () => void;
  getRecoveryAttemptCount?: () => number;
  getLogoutAttemptCount?: () => number;
  getRecoveryGuardSnapshot?: () => {
    authStateRef: AuthStatus;
    sessionRevisionMatches: boolean;
    logoutInProgress: boolean;
  };
}

declare global {
  interface Window {
    __CARELOG_TEST_AUTH_CONTROL__?: AuthTestControl;
  }
}

export type InMemoryAuthCommandOutcome =
  | 'success'
  | 'invalid-credentials'
  | 'generic-failure'
  | 'forbidden'
  | 'server'
  | 'network'
  | 'unknown';

export type InMemoryAuthRecoveryOutcome =
  Exclude<InMemoryAuthCommandOutcome, 'invalid-credentials' | 'generic-failure'> | 'unauthorized';

export type InMemoryAuthBootstrapMode = 'anonymous' | 'authenticated' | 'recoverable' | 'error';

/**
 * Serializable configuration used only by the test bootstrap. It gives tests a
 * deterministic adapter without putting a URL, token, cookie, or query switch in
 * the product surface.
 */
export interface InMemoryAuthAdapterOptions {
  bootstrap?: InMemoryAuthBootstrapMode;
  bootstrapFailure?: AuthErrorKind;
  login?: InMemoryAuthCommandOutcome;
  signup?: InMemoryAuthCommandOutcome;
  recovery?: InMemoryAuthRecoveryOutcome;
  logout?: AuthLogoutResult['status'];
  /** Test-only timing controls for exercising async auth boundaries. */
  bootstrapDelayMs?: number;
  recoveryDelayMs?: number;
  logoutDelayMs?: number;
}
