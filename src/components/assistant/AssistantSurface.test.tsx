import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import {
  createDeterministicAssistantAdapter,
  type AssistantAdapter,
} from '@/assistant/assistantAdapter';
import type { ResolvedAssistantContext } from '@/assistant/assistantTypes';
import { AssistantSurface } from '@/components/assistant/AssistantSurface';
import { I18nProvider } from '@/i18n/I18nContext';
import { landlordTenantScenario } from '@/fixtures/scenarios';

const customer = {
  ...landlordTenantScenario.customer,
  workspace: landlordTenantScenario.workspace,
  context: landlordTenantScenario.context,
  interaction: landlordTenantScenario.interaction,
};

const customerContext: ResolvedAssistantContext = {
  navigation: {
    context: { kind: 'customer', customerId: customer.id },
    returnTo: { kind: 'customer-detail', customerId: customer.id },
  },
  customer,
};

function renderSurface(
  adapter: AssistantAdapter | null = createDeterministicAssistantAdapter({ latencyMs: 0 }),
  onSaveCustomerMemo?: (memo: string) => unknown,
) {
  return render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <AssistantSurface
          context={customerContext}
          adapter={adapter}
          onBack={vi.fn()}
          onSaveCustomerMemo={onSaveCustomerMemo}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe('Assistant surface', () => {
  it('starts with contextual suggested actions and a labelled free question', () => {
    renderSurface();

    expect(screen.getByRole('heading', { name: 'Assistant' })).toBeVisible();
    expect(screen.getByText('고객')).toBeVisible();
    expect(screen.getByText('박세입')).toBeVisible();
    expect(
      screen.getAllByRole('button', { name: /최근 흐름 정리|다음에 확인할 질문/ }).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText('직접 질문')).toBeVisible();
    expect(screen.getByRole('button', { name: '질문 보내기' })).toBeDisabled();
  });

  it('does not fabricate a result without an explicitly injected adapter', () => {
    renderSurface(null);

    expect(screen.getByRole('status')).toHaveTextContent('예시 결과를 자동으로 표시하지 않습니다.');
    expect(screen.getByRole('button', { name: '최근 흐름 정리' })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: '정리 결과' })).not.toBeInTheDocument();
  });

  it('moves from loading to a bounded fixture result and prevents duplicate requests', async () => {
    const request = vi.fn(() => new Promise<never>(() => undefined));
    renderSurface({ request });

    const action = screen.getByRole('button', { name: '최근 흐름 정리' });
    fireEvent.click(action);
    fireEvent.click(action);

    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('내용을 정리하는 중입니다…');
    expect(screen.getByRole('button', { name: '최근 흐름 정리' })).toBeDisabled();
  });

  it('keeps Customer state unchanged until an explicit memo save', async () => {
    const saveCustomerMemo = vi.fn(() => ({ id: customer.id }));
    renderSurface(undefined, saveCustomerMemo);

    fireEvent.click(screen.getByRole('button', { name: '최근 흐름 정리' }));
    await screen.findByRole('heading', { name: '정리 결과' });
    fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));

    const memo = screen.getByLabelText('고객 메모');
    fireEvent.change(memo, { target: { value: '사용자가 확인한 메모' } });
    expect(saveCustomerMemo).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
    expect(saveCustomerMemo).toHaveBeenCalledTimes(1);
    expect(saveCustomerMemo).toHaveBeenCalledWith('사용자가 확인한 메모');
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
  });

  it('connects retry to the injected adapter and exposes error semantics', async () => {
    const request = vi
      .fn<AssistantAdapter['request']>()
      .mockRejectedValueOnce(new Error('fixture failure'))
      .mockResolvedValueOnce({ summary: '다시 정리했습니다.', nextSteps: [] });
    renderSurface({ request });

    fireEvent.click(screen.getByRole('button', { name: '최근 흐름 정리' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByRole('heading', { name: '정리 결과' });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('keeps the memo editor open when the canonical save rejects', async () => {
    const saveCustomerMemo = vi
      .fn()
      .mockRejectedValueOnce(new Error('memo save failed'))
      .mockResolvedValueOnce({ id: customer.id });
    renderSurface(undefined, saveCustomerMemo);

    fireEvent.click(screen.getByRole('button', { name: '최근 흐름 정리' }));
    await screen.findByRole('heading', { name: '정리 결과' });
    fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));

    expect(
      await screen.findByText('메모를 저장하지 못했습니다. 다시 시도해 주세요.'),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: '메모 저장' })).toBeVisible();
    expect(screen.queryByText('고객 메모를 저장했습니다.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    expect(saveCustomerMemo).toHaveBeenCalledTimes(2);
  });
});

it('saves the revision captured with the memo draft when the event refreshes', async () => {
  const event = {
    id: 'event-1',
    customerId: customer.id,
    status: 'PLANNED' as const,
    scheduledAt: '2026-12-01T10:00:00Z',
    note: 'original memo',
    revision: 1,
  };
  const context: ResolvedAssistantContext = {
    navigation: {
      context: { kind: 'planned-event', customerId: customer.id, eventId: event.id },
      returnTo: { kind: 'event-detail', customerId: customer.id, eventId: event.id },
    },
    customer,
    event,
  };
  const onSave = vi.fn(() => ({ id: event.id }));
  const adapter = createDeterministicAssistantAdapter({ latencyMs: 0 });
  const view = (value: ResolvedAssistantContext) => (
    <MemoryRouter>
      <I18nProvider locale="ko">
        <AssistantSurface
          context={value}
          adapter={adapter}
          onBack={vi.fn()}
          onSaveEventMemo={onSave}
        />
      </I18nProvider>
    </MemoryRouter>
  );
  const { rerender } = render(view(context));
  fireEvent.change(screen.getByLabelText('직접 질문'), { target: { value: '다음 방문 준비' } });
  fireEvent.click(screen.getByRole('button', { name: '질문 보내기' }));
  await screen.findByRole('heading', { name: '정리 결과' });
  fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
  expect((screen.getByLabelText('메모') as HTMLTextAreaElement).value).toContain('original memo');
  rerender(view({ ...context, event: { ...event, note: 'updated elsewhere', revision: 2 } }));
  fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
  expect(onSave).toHaveBeenCalledWith(expect.stringContaining('original memo'), 1);
});

it('keeps a conflicted event memo draft until the latest note is reviewed', async () => {
  const { CarelogHttpError } = await import('@/integrations/carelog/errors');
  const event = {
    id: 'e',
    customerId: customer.id,
    status: 'PLANNED' as const,
    scheduledAt: '2026-12-01T10:00:00Z',
    note: 'old note',
    revision: 1,
  };
  const context: ResolvedAssistantContext = {
    navigation: {
      context: { kind: 'planned-event', customerId: customer.id, eventId: event.id },
      returnTo: { kind: 'event-detail', customerId: customer.id, eventId: event.id },
    },
    customer,
    event,
  };
  const save = vi
    .fn()
    .mockRejectedValueOnce(new CarelogHttpError(409))
    .mockResolvedValue({ id: event.id });
  const reload = vi.fn().mockResolvedValue({ ...event, note: 'latest note', revision: 2 });
  render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <AssistantSurface
          context={context}
          adapter={createDeterministicAssistantAdapter({ latencyMs: 0 })}
          onBack={vi.fn()}
          onSaveEventMemo={save}
          onReloadEvent={reload}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText('직접 질문'), { target: { value: '방문 준비' } });
  fireEvent.click(screen.getByRole('button', { name: '질문 보내기' }));
  await screen.findByRole('heading', { name: '정리 결과' });
  fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
  fireEvent.change(screen.getByLabelText('메모'), { target: { value: 'my draft' } });
  fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
  await screen.findByText(/latest note/);
  expect(screen.getByLabelText('메모')).toHaveValue('my draft');
  expect(screen.getByRole('button', { name: '메모 저장' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '최신 내용 확인 후 계속 수정' }));
  expect(screen.getByLabelText('메모')).toHaveValue('my draft');
  fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith('my draft', 2);
});

it('ignores a previous conflict reload after the memo editor is reopened', async () => {
  const { CarelogHttpError } = await import('@/integrations/carelog/errors');
  const event = {
    id: 'e',
    customerId: customer.id,
    status: 'PLANNED' as const,
    scheduledAt: '2026-12-01T10:00:00Z',
    note: 'old note',
    revision: 1,
  };
  const context: ResolvedAssistantContext = {
    navigation: {
      context: { kind: 'planned-event', customerId: customer.id, eventId: event.id },
      returnTo: { kind: 'event-detail', customerId: customer.id, eventId: event.id },
    },
    customer,
    event,
  };
  let resolveReload!: (value: typeof event) => void;
  const reload = vi.fn(
    () =>
      new Promise<typeof event>((resolve) => {
        resolveReload = resolve;
      }),
  );
  const save = vi.fn().mockRejectedValueOnce(new CarelogHttpError(409));
  render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <AssistantSurface
          context={context}
          adapter={createDeterministicAssistantAdapter({ latencyMs: 0 })}
          onBack={vi.fn()}
          onSaveEventMemo={save}
          onReloadEvent={reload}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText('직접 질문'), { target: { value: '방문 준비' } });
  fireEvent.click(screen.getByRole('button', { name: '질문 보내기' }));
  await screen.findByRole('heading', { name: '정리 결과' });
  fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
  fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  fireEvent.click(document.querySelector('[data-assistant-memo-cancel]')!);
  fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
  resolveReload({ ...event, note: 'stale reload', revision: 2 });
  await waitFor(() => expect(screen.getByRole('button', { name: '메모 저장' })).toBeEnabled());
  expect(screen.queryByText(/stale reload/)).not.toBeInTheDocument();
});

it('retains a conflicted draft without retry when no compatible reload exists', async () => {
  const { CarelogHttpError } = await import('@/integrations/carelog/errors');
  const event = {
    id: 'e',
    customerId: customer.id,
    status: 'PLANNED' as const,
    scheduledAt: '2026-12-01T10:00:00Z',
    note: 'old',
    revision: 1,
  };
  const context: ResolvedAssistantContext = {
    navigation: {
      context: { kind: 'planned-event', customerId: customer.id, eventId: event.id },
      returnTo: { kind: 'event-detail', customerId: customer.id, eventId: event.id },
    },
    customer,
    event,
  };
  const save = vi.fn().mockRejectedValue(new CarelogHttpError(409));
  render(
    <MemoryRouter>
      <I18nProvider locale="ko">
        <AssistantSurface
          context={context}
          adapter={createDeterministicAssistantAdapter({ latencyMs: 0 })}
          onBack={vi.fn()}
          onSaveEventMemo={save}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
  fireEvent.change(screen.getByLabelText('직접 질문'), { target: { value: '방문 준비' } });
  fireEvent.click(screen.getByRole('button', { name: '질문 보내기' }));
  await screen.findByRole('heading', { name: '정리 결과' });
  fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
  fireEvent.change(screen.getByLabelText('메모'), { target: { value: 'synthetic draft' } });
  fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
  await screen.findByText(
    '이 화면에서는 최신 메모를 불러올 수 없어요. 편집을 닫고 다시 시작해 주세요.',
  );
  expect(screen.getByLabelText('메모')).toHaveValue('synthetic draft');
  expect(screen.getByRole('button', { name: '메모 저장' })).toBeDisabled();
  expect(save).toHaveBeenCalledTimes(1);
});

it('requires a new synthetic preparation after a conflicted draft is cancelled', async () => {
  vi.stubEnv('VITE_SYNTHETIC_PANEL', 'enabled');
  try {
    const { CarelogHttpError } = await import('@/integrations/carelog/errors');
    const event = {
      id: 'e',
      customerId: customer.id,
      status: 'PLANNED' as const,
      scheduledAt: '2026-12-01T10:00:00Z',
      note: 'old',
      revision: 1,
    };
    const context: ResolvedAssistantContext = {
      navigation: {
        context: { kind: 'planned-event', customerId: customer.id, eventId: event.id },
        returnTo: { kind: 'event-detail', customerId: customer.id, eventId: event.id },
      },
      customer,
      event,
    };
    const adapter = createDeterministicAssistantAdapter({ latencyMs: 0 });
    const request = vi.spyOn(adapter, 'request');
    const save = vi.fn().mockRejectedValue(new CarelogHttpError(409));
    render(
      <MemoryRouter>
        <I18nProvider locale="ko">
          <AssistantSurface
            context={context}
            adapter={adapter}
            onBack={vi.fn()}
            onSaveEventMemo={save}
          />
        </I18nProvider>
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText('직접 질문'), { target: { value: '방문 준비' } });
    fireEvent.click(screen.getByRole('button', { name: '질문 보내기' }));
    await screen.findByRole('heading', { name: '정리 결과' });
    fireEvent.click(screen.getByRole('button', { name: '메모에 추가' }));
    fireEvent.click(screen.getByRole('button', { name: '메모 저장' }));
    await screen.findByText(
      '이 화면에서는 최신 메모를 불러올 수 없어요. 편집을 닫고 다시 시작해 주세요.',
    );
    fireEvent.click(document.querySelector('[data-assistant-memo-cancel]')!);
    expect(screen.queryByRole('button', { name: '메모에 추가' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '질문 보내기' }));
    await screen.findByRole('heading', { name: '정리 결과' });
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
  }
});
