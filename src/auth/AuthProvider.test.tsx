import { render, screen, waitFor } from '@testing-library/react';
import { act, useEffect, useState } from 'react';
import { AuthProvider, useAuth, type AuthContextValue } from '@/auth/AuthProvider';
import {
  AUTH_ERROR_KIND,
  AUTH_STATE,
  type AuthBootstrapResult,
  type AuthCommandResult,
  type AuthErrorKind,
  type AuthPort,
  type AuthStatus,
} from '@/auth/authTypes';
import { createInMemoryAuthPort } from '@/auth/inMemoryAuthAdapter';
import { createUnavailableAuthPort } from '@/auth/unavailableAuthPort';
import { CUSTOMER_FIXTURE_RECORDS } from '@/fixtures/scenarios';
import { SCHEDULE_FIXTURE } from '@/fixtures/schedule';
import { CustomerStoreProvider, useOptionalCustomerStore } from '@/state/CustomerStoreContext';
import { EventStoreProvider, useOptionalEventStore } from '@/state/EventStoreContext';

function Probe() {
  const auth = useAuth();
  const customerStore = useOptionalCustomerStore();
  const eventStore = useOptionalEventStore();
  const [mountId] = useState(() => Math.random().toString(36));
  return (
    <div>
      <output data-auth-state>{auth.authState.status}</output>
      <output data-operation-error>{auth.operationError?.failure.kind ?? ''}</output>
      <output data-server-session-unconfirmed>{String(auth.serverSessionUnconfirmed)}</output>
      <button type="button" onClick={auth.dismissServerSessionNotice}>
        dismiss notice
      </button>
      {customerStore && eventStore ? (
        <>
          <output data-customer-count>{customerStore.customers.length}</output>
          <output data-event-count>{eventStore.events.length}</output>
          <output data-provider-mounts>{mountId}</output>
        </>
      ) : null}
      <button
        type="button"
        onClick={() => auth.reportFailure({ kind: AUTH_ERROR_KIND.UNAUTHORIZED })}
      >
        401
      </button>
      <button type="button" onClick={() => auth.reportFailure({ kind: AUTH_ERROR_KIND.FORBIDDEN })}>
        403
      </button>
      <button type="button" onClick={() => auth.reportFailure({ kind: AUTH_ERROR_KIND.SERVER })}>
        5xx
      </button>
      <button type="button" onClick={() => auth.reportFailure({ kind: AUTH_ERROR_KIND.NETWORK })}>
        network
      </button>
      <button type="button" onClick={() => void auth.logout()}>
        logout
      </button>
      <button type="button" onClick={() => void auth.retryOperation()}>
        retry
      </button>
      <button type="button" onClick={auth.retryBootstrap}>
        retry bootstrap
      </button>
    </div>
  );
}

function renderProbe(port: AuthPort) {
  return render(
    <AuthProvider authPort={port}>
      <Probe />
    </AuthProvider>,
  );
}

type RecoveryGuardDiagnostic = {
  renderedAuthState: AuthStatus;
  authStateRef: AuthStatus;
  sessionRevisionMatches: boolean;
  logoutInProgress: boolean;
  recoveryCallsBefore: number;
  recoveryCallsAfter: number;
};

function ReportUnauthorizedWhenAuthenticated({
  recoveries,
  diagnostics,
}: {
  recoveries: readonly unknown[];
  diagnostics: RecoveryGuardDiagnostic[];
}) {
  const auth = useAuth();
  const authStatus = auth.authState.status;
  const reportFailure = auth.reportFailure;

  useEffect(() => {
    if (authStatus !== AUTH_STATE.AUTHENTICATED) return;
    const snapshot = window.__CARELOG_TEST_AUTH_CONTROL__?.getRecoveryGuardSnapshot?.();
    if (!snapshot) throw new Error('Test auth recovery snapshot is unavailable.');

    const recoveryCallsBefore = recoveries.length;
    reportFailure({ kind: AUTH_ERROR_KIND.UNAUTHORIZED });
    diagnostics.push({
      renderedAuthState: authStatus,
      ...snapshot,
      recoveryCallsBefore,
      recoveryCallsAfter: recoveries.length,
    });
  }, [authStatus, reportFailure, diagnostics, recoveries]);

  return <output data-auth-state>{authStatus}</output>;
}

let capturedAuth: AuthContextValue;
function CaptureAuthContext() {
  const auth = useAuth();
  useEffect(() => {
    capturedAuth = auth;
  }, [auth]);
  return <output data-auth-state>{auth.authState.status}</output>;
}

function renderCapturedAuth(port: AuthPort) {
  return render(
    <AuthProvider authPort={port}>
      <CaptureAuthContext />
    </AuthProvider>,
  );
}

async function expectState(status: string) {
  await waitFor(() =>
    expect(document.querySelector('[data-auth-state]')).toHaveTextContent(status),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function createControlledBootstrapPort() {
  const bootstraps: Array<ReturnType<typeof deferred<AuthBootstrapResult>>> = [];
  const port: AuthPort = {
    bootstrapSession: () => {
      const request = deferred<AuthBootstrapResult>();
      bootstraps.push(request);
      return request.promise;
    },
    login: async (): Promise<AuthCommandResult> => ({ ok: true }),
    signup: async (): Promise<AuthCommandResult> => ({ ok: true }),
    logout: async () => ({ status: 'revoked' }) as const,
    recoverSession: async (): Promise<AuthCommandResult> => ({ ok: true }),
  };
  return { port, bootstraps };
}

function createControlledRecoveryPort() {
  const recoveries: Array<ReturnType<typeof deferred<AuthCommandResult>>> = [];
  const port: AuthPort = {
    bootstrapSession: async () => ({ status: 'authenticated' }),
    login: async (): Promise<AuthCommandResult> => ({ ok: true }),
    signup: async (): Promise<AuthCommandResult> => ({ ok: true }),
    logout: async () => ({ status: 'revoked' }) as const,
    recoverSession: () => {
      const recovery = deferred<AuthCommandResult>();
      recoveries.push(recovery);
      return recovery.promise;
    },
  };
  return { port, recoveries };
}

it('bootstraps an anonymous session without exposing a product boolean shortcut', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'anonymous' });
  renderProbe(port);
  expect(document.querySelector('[data-auth-state]')).toHaveTextContent(AUTH_STATE.BOOTSTRAPPING);
  await expectState(AUTH_STATE.ANONYMOUS);
  expect(port.bootstrapAttemptCount).toBe(1);
});

it('allows one recovery attempt per independent 401 episode', async () => {
  const { port, recoveries } = createControlledRecoveryPort();
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);

  await act(async () => {
    screen.getByRole('button', { name: '401' }).click();
    screen.getByRole('button', { name: '401' }).click();
  });
  await expectState(AUTH_STATE.RECOVERING);
  expect(recoveries).toHaveLength(1);

  await act(async () => {
    recoveries[0]!.resolve({ ok: true });
    await recoveries[0]!.promise;
  });
  await expectState(AUTH_STATE.AUTHENTICATED);

  await act(async () => {
    screen.getByRole('button', { name: '401' }).click();
  });
  await expectState(AUTH_STATE.RECOVERING);
  expect(recoveries).toHaveLength(2);

  await act(async () => {
    recoveries[1]!.resolve({ ok: true });
    await recoveries[1]!.promise;
  });
  await expectState(AUTH_STATE.AUTHENTICATED);
  expect(recoveries).toHaveLength(2);
});

it('coalesces concurrent 401 signals into one recovery promise', async () => {
  const port = createInMemoryAuthPort({
    bootstrap: 'authenticated',
    recovery: 'success',
    recoveryDelayMs: 20,
  });
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);

  await act(async () => {
    screen.getByRole('button', { name: '401' }).click();
    screen.getByRole('button', { name: '401' }).click();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });

  expect(document.querySelector('[data-auth-state]')).toHaveTextContent(AUTH_STATE.AUTHENTICATED);
  expect(port.recoveryAttemptCount).toBe(1);
});

it('returns to anonymous after a rejected refresh credential', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated' });
  let recoveryCalls = 0;
  port.recoverSession = async () => {
    recoveryCalls += 1;
    return { ok: false, failure: { kind: AUTH_ERROR_KIND.UNAUTHORIZED } };
  };
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);
  await act(async () => {
    screen.getByRole('button', { name: '401' }).click();
    await Promise.resolve();
  });
  await expectState(AUTH_STATE.ANONYMOUS);
  expect(recoveryCalls).toBe(1);
});

it('clears the in-memory session after unauthorized recovery', async () => {
  const port = createInMemoryAuthPort({
    bootstrap: 'authenticated',
    recovery: 'unauthorized',
  });

  expect(await port.bootstrapSession()).toEqual({ status: 'authenticated' });
  expect(await port.recoverSession()).toEqual({
    ok: false,
    failure: { kind: AUTH_ERROR_KIND.UNAUTHORIZED },
  });
  expect(await port.bootstrapSession()).toEqual({ status: 'anonymous' });
});

it('uses the committed authenticated state before a consumer effect reports 401', async () => {
  const { port, recoveries } = createControlledRecoveryPort();
  const diagnostics: RecoveryGuardDiagnostic[] = [];
  render(
    <AuthProvider authPort={port}>
      <ReportUnauthorizedWhenAuthenticated recoveries={recoveries} diagnostics={diagnostics} />
    </AuthProvider>,
  );

  await waitFor(() => expect(diagnostics).toHaveLength(1));
  expect(diagnostics).toEqual([
    {
      renderedAuthState: AUTH_STATE.AUTHENTICATED,
      authStateRef: AUTH_STATE.AUTHENTICATED,
      sessionRevisionMatches: true,
      logoutInProgress: false,
      recoveryCallsBefore: 0,
      recoveryCallsAfter: 1,
    },
  ]);
  expect(recoveries).toHaveLength(1);
});

it.each([AUTH_ERROR_KIND.FORBIDDEN, AUTH_ERROR_KIND.SERVER, AUTH_ERROR_KIND.NETWORK] as const)(
  'preserves the authenticated session when recovery fails with %s',
  async (kind) => {
    const { port, recoveries } = createControlledRecoveryPort();
    renderProbe(port);
    await expectState(AUTH_STATE.AUTHENTICATED);

    await act(async () => {
      screen.getByRole('button', { name: '401' }).click();
    });
    await waitFor(() => expect(recoveries).toHaveLength(1));

    await act(async () => {
      recoveries[0]!.resolve({ ok: false, failure: { kind } });
      await recoveries[0]!.promise;
    });

    await expectState(AUTH_STATE.AUTHENTICATED);
    expect(document.querySelector('[data-operation-error]')).toHaveTextContent(kind);
  },
);

it.each([
  [AUTH_ERROR_KIND.FORBIDDEN, '403'],
  [AUTH_ERROR_KIND.SERVER, '5xx'],
  [AUTH_ERROR_KIND.NETWORK, 'network'],
] as const)(
  '%s preserves authenticated state and exposes an operation error',
  async (kind: AuthErrorKind, action: string) => {
    const port = createInMemoryAuthPort({ bootstrap: 'authenticated' });
    renderProbe(port);
    await expectState(AUTH_STATE.AUTHENTICATED);
    screen.getByRole('button', { name: action }).click();
    await waitFor(() =>
      expect(document.querySelector('[data-operation-error]')).toHaveTextContent(kind),
    );
    expect(document.querySelector('[data-auth-state]')).toHaveTextContent(AUTH_STATE.AUTHENTICATED);
  },
);

it('clears the session on logout while leaving auth ownership separate from product state', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated' });
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);
  screen.getByRole('button', { name: 'logout' }).click();
  await expectState(AUTH_STATE.ANONYMOUS);
});

it('keeps the user signed out and surfaces a non-blocking notice when the server session is unconfirmed', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated', logout: 'local_only' });
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);
  expect(document.querySelector('[data-server-session-unconfirmed]')).toHaveTextContent('false');

  screen.getByRole('button', { name: 'logout' }).click();
  await expectState(AUTH_STATE.ANONYMOUS);
  await waitFor(() =>
    expect(document.querySelector('[data-server-session-unconfirmed]')).toHaveTextContent('true'),
  );
  expect(document.querySelector('[data-operation-error]')).toHaveTextContent('');

  screen.getByRole('button', { name: 'dismiss notice' }).click();
  await waitFor(() =>
    expect(document.querySelector('[data-server-session-unconfirmed]')).toHaveTextContent('false'),
  );
});

it('does not show the notice when the server confirms logout', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated', logout: 'revoked' });
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);

  screen.getByRole('button', { name: 'logout' }).click();
  await expectState(AUTH_STATE.ANONYMOUS);
  expect(document.querySelector('[data-server-session-unconfirmed]')).toHaveTextContent('false');
});

it('reports the port status to the caller and treats a rejected port call as unconfirmed', async () => {
  const base = createInMemoryAuthPort({ bootstrap: 'authenticated', logout: 'local_only' });
  const rejecting: AuthPort = {
    ...base,
    logout: async () => {
      throw new Error('transport exploded');
    },
  };
  renderCapturedAuth(rejecting);
  await expectState(AUTH_STATE.AUTHENTICATED);

  await expect(capturedAuth.logout()).resolves.toEqual({ status: 'local_only' });
  await expectState(AUTH_STATE.ANONYMOUS);
  await waitFor(() => expect(capturedAuth.serverSessionUnconfirmed).toBe(true));
});

it('invokes logout once when the action is submitted repeatedly while pending', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated', logoutDelayMs: 20 });
  renderProbe(port);
  await expectState(AUTH_STATE.AUTHENTICATED);

  screen.getByRole('button', { name: 'logout' }).click();
  screen.getByRole('button', { name: 'logout' }).click();
  await expectState(AUTH_STATE.ANONYMOUS);
  expect(port.logoutAttemptCount).toBe(1);
});

it('ignores a stale bootstrap result after a newer retry wins', async () => {
  const { port, bootstraps } = createControlledBootstrapPort();
  renderProbe(port);
  await waitFor(() => expect(bootstraps).toHaveLength(1));

  screen.getByRole('button', { name: 'retry bootstrap' }).click();
  await waitFor(() => expect(bootstraps).toHaveLength(2));

  await act(async () => {
    bootstraps[1].resolve({ status: 'anonymous' });
    await Promise.resolve();
  });
  await expectState(AUTH_STATE.ANONYMOUS);

  await act(async () => {
    bootstraps[0].resolve({ status: 'authenticated' });
    await Promise.resolve();
  });
  expect(document.querySelector('[data-auth-state]')).toHaveTextContent(AUTH_STATE.ANONYMOUS);
});

it('ignores a late bootstrap result after the provider unmounts', async () => {
  const { port, bootstraps } = createControlledBootstrapPort();
  const { unmount } = renderProbe(port);
  await waitFor(() => expect(bootstraps).toHaveLength(1));
  unmount();

  await act(async () => {
    bootstraps[0].resolve({ status: 'authenticated' });
    await Promise.resolve();
  });
  expect(document.querySelector('[data-auth-state]')).not.toBeInTheDocument();
});

it('uses an unavailable production boundary that cannot authenticate arbitrary credentials', async () => {
  const port = createUnavailableAuthPort();
  expect(await port.bootstrapSession()).toEqual({ status: 'anonymous' });
  expect(await port.login({ account: 'anything@example.com', secret: 'anything' })).toEqual({
    ok: false,
    failure: { kind: AUTH_ERROR_KIND.UNKNOWN },
  });
  expect(
    await port.signup({
      account: 'anything@example.com',
      secret: 'anything',
      name: 'anything',
      email: 'anything@example.com',
    }),
  ).toEqual({
    ok: false,
    failure: { kind: AUTH_ERROR_KIND.UNKNOWN },
  });
});

it('preserves Customer and Event providers through authenticated failures and recovery', async () => {
  const { port, recoveries } = createControlledRecoveryPort();
  render(
    <AuthProvider authPort={port}>
      <CustomerStoreProvider initialCustomers={CUSTOMER_FIXTURE_RECORDS}>
        <EventStoreProvider initialEvents={SCHEDULE_FIXTURE.events}>
          <Probe />
        </EventStoreProvider>
      </CustomerStoreProvider>
    </AuthProvider>,
  );

  await expectState(AUTH_STATE.AUTHENTICATED);
  expect(document.querySelector('[data-customer-count]')).toHaveTextContent(
    String(CUSTOMER_FIXTURE_RECORDS.length),
  );
  expect(document.querySelector('[data-event-count]')).toHaveTextContent(
    String(SCHEDULE_FIXTURE.events.length),
  );
  const providerMountId = document.querySelector('[data-provider-mounts]')?.textContent;
  expect(providerMountId).toBeTruthy();

  for (const action of ['403', '5xx', 'network']) {
    screen.getByRole('button', { name: action }).click();
    await waitFor(() =>
      expect(document.querySelector('[data-operation-error]')).not.toHaveTextContent(''),
    );
    expect(document.querySelector('[data-auth-state]')).toHaveTextContent(AUTH_STATE.AUTHENTICATED);
    expect(document.querySelector('[data-customer-count]')).toHaveTextContent(
      String(CUSTOMER_FIXTURE_RECORDS.length),
    );
    expect(document.querySelector('[data-event-count]')).toHaveTextContent(
      String(SCHEDULE_FIXTURE.events.length),
    );
    expect(document.querySelector('[data-provider-mounts]')).toHaveTextContent(providerMountId!);
  }

  await act(async () => {
    screen.getByRole('button', { name: '401' }).click();
  });
  await expectState(AUTH_STATE.RECOVERING);
  expect(recoveries).toHaveLength(1);
  expect(document.querySelector('[data-customer-count]')).toHaveTextContent(
    String(CUSTOMER_FIXTURE_RECORDS.length),
  );
  expect(document.querySelector('[data-event-count]')).toHaveTextContent(
    String(SCHEDULE_FIXTURE.events.length),
  );
  expect(document.querySelector('[data-provider-mounts]')).toHaveTextContent(providerMountId!);

  await act(async () => {
    recoveries[0]!.resolve({ ok: true });
    await recoveries[0]!.promise;
  });
  await expectState(AUTH_STATE.AUTHENTICATED);
  expect(document.querySelector('[data-customer-count]')).toHaveTextContent(
    String(CUSTOMER_FIXTURE_RECORDS.length),
  );
  expect(document.querySelector('[data-event-count]')).toHaveTextContent(
    String(SCHEDULE_FIXTURE.events.length),
  );
  expect(document.querySelector('[data-provider-mounts]')).toHaveTextContent(providerMountId!);
});

it('does not let an old retry handler restart or clear the current session error', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated' });
  renderCapturedAuth(port);
  await expectState(AUTH_STATE.AUTHENTICATED);

  let oldRetryCalls = 0;
  await act(async () => {
    capturedAuth.reportFailure({ kind: AUTH_ERROR_KIND.NETWORK }, () => {
      oldRetryCalls += 1;
    });
  });
  const oldRetryOperation = capturedAuth.retryOperation;

  await act(async () => {
    await capturedAuth.login({ account: 'synthetic-b', secret: 'test' });
  });
  let currentRetryCalls = 0;
  await act(async () => {
    capturedAuth.reportFailure({ kind: AUTH_ERROR_KIND.NETWORK }, () => {
      currentRetryCalls += 1;
    });
  });
  const currentError = capturedAuth.operationError;
  expect(currentError?.failure.kind).toBe(AUTH_ERROR_KIND.NETWORK);

  await act(async () => {
    await oldRetryOperation();
  });
  expect(capturedAuth.operationError).toBe(currentError);
  expect(oldRetryCalls).toBe(0);
  expect(currentRetryCalls).toBe(0);

  await act(async () => {
    await capturedAuth.retryOperation();
  });
  expect(currentRetryCalls).toBe(1);
  expect(capturedAuth.operationError).toBeNull();
});

it('fails closed only for the session revision that owns the terminal 401', async () => {
  const port = createInMemoryAuthPort({ bootstrap: 'authenticated' });
  renderCapturedAuth(port);
  await expectState(AUTH_STATE.AUTHENTICATED);
  const revisionA = capturedAuth.sessionRevision;

  await act(async () => {
    await capturedAuth.login({ account: 'synthetic-b', secret: 'test' });
  });
  const revisionB = capturedAuth.sessionRevision;
  expect(capturedAuth.isSessionCurrent(revisionA)).toBe(false);
  expect(capturedAuth.failClosedSession(revisionA)).toBe(false);
  expect(capturedAuth.authState.status).toBe(AUTH_STATE.AUTHENTICATED);

  expect(capturedAuth.failClosedSession(revisionB)).toBe(true);
  await expectState(AUTH_STATE.ANONYMOUS);
});

it('cancels a pending login on provider unmount and rejects login calls through stale handlers', async () => {
  const login = deferred<AuthCommandResult>();
  let loginCalls = 0;
  let cancelCalls = 0;
  const port: AuthPort = {
    bootstrapSession: async () => ({ status: 'anonymous' }),
    login: () => {
      loginCalls += 1;
      return login.promise;
    },
    cancelPendingLogin: () => {
      cancelCalls += 1;
    },
    signup: async () => ({ ok: false, failure: { kind: AUTH_ERROR_KIND.UNKNOWN } }),
    logout: async () => ({ status: 'revoked' }) as const,
    recoverSession: async () => ({ ok: false, failure: { kind: AUTH_ERROR_KIND.UNAUTHORIZED } }),
  };
  const view = renderCapturedAuth(port);
  await expectState(AUTH_STATE.ANONYMOUS);
  let pending!: Promise<AuthCommandResult>;
  await act(async () => {
    pending = capturedAuth.login({ account: 'synthetic-a', secret: 'test' });
  });
  view.unmount();
  expect(cancelCalls).toBe(1);
  await expect(
    capturedAuth.login({ account: 'synthetic-b', secret: 'test' }),
  ).resolves.toMatchObject({
    ok: false,
  });
  expect(loginCalls).toBe(1);

  await act(async () => {
    login.resolve({ ok: true });
    await pending;
  });
});
