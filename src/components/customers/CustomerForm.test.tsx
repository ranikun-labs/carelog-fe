import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import { CustomerForm, type CustomerFormValues } from '@/components/customers/CustomerForm';
import { CarelogHttpError } from '@/integrations/carelog/errors';
import { I18nProvider } from '@/i18n/I18nContext';
import { CustomerFormDraftProvider } from '@/state/CustomerFormDraftContext';

function renderForm(mode: 'create' | 'edit' = 'create', onSubmit = vi.fn()) {
  render(
    <I18nProvider locale="ko">
      <CustomerForm
        mode={mode}
        initialValues={
          mode === 'edit' ? { displayName: '기존 고객', customerMemo: '기존 메모' } : {}
        }
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    </I18nProvider>,
  );
  return onSubmit;
}

function submitForm() {
  const form = document.querySelector<HTMLFormElement>('[data-customer-form]');
  if (!form) throw new Error('Customer form was not rendered.');
  fireEvent.submit(form);
}

function DraftFormHarness({
  showForm = true,
  draftKey = 'create',
  initialValues = {},
  onSubmit,
  onCancel,
}: {
  showForm?: boolean;
  draftKey?: 'create' | `edit:${string}`;
  initialValues?: { displayName?: string; customerMemo?: string };
  onSubmit?: (values: CustomerFormValues) => boolean | void;
  onCancel?: () => void;
}) {
  const submitHandler = onSubmit ?? vi.fn<(values: CustomerFormValues) => void>();
  const cancelHandler = onCancel ?? vi.fn();

  return (
    <MemoryRouter initialEntries={['/app/customers/new']}>
      <I18nProvider locale="ko">
        <CustomerFormDraftProvider>
          {showForm ? (
            <CustomerForm
              mode={draftKey === 'create' ? 'create' : 'edit'}
              draftKey={draftKey}
              initialValues={initialValues}
              onSubmit={submitHandler}
              onCancel={cancelHandler}
            />
          ) : null}
        </CustomerFormDraftProvider>
      </I18nProvider>
    </MemoryRouter>
  );
}

describe('CustomerForm', () => {
  it('rejects a blank displayName and does not submit', () => {
    const onSubmit = renderForm();
    submitForm();

    expect(screen.getByRole('alert')).toHaveTextContent('고객 이름을 입력해 주세요.');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('allows a valid retry after a validation failure', () => {
    const onSubmit = renderForm();
    submitForm();
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '재시도 고객' } });
    submitForm();

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('submits the required name and optional explicit memo', () => {
    const onSubmit = renderForm();
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '  새 고객  ' } });
    submitForm();

    expect(onSubmit).toHaveBeenCalledWith(
      { displayName: '새 고객', customerMemo: '' },
      expect.objectContaining({ allowLeave: expect.any(Function) }),
    );
  });

  it('loads and submits edit fields without changing the customer identity', () => {
    const onSubmit = renderForm('edit');
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '수정 고객' } });
    fireEvent.change(screen.getByLabelText('고객 메모'), { target: { value: '' } });
    submitForm();

    expect(onSubmit).toHaveBeenCalledWith(
      { displayName: '수정 고객', customerMemo: '' },
      expect.objectContaining({ allowLeave: expect.any(Function) }),
    );
    expect(screen.getByRole('button', { name: '저장' })).toBeVisible();
  });

  it('shows an authentication save error and allows the customer edit to be retried', async () => {
    const onSubmit = vi
      .fn<(values: CustomerFormValues) => Promise<boolean>>()
      .mockRejectedValueOnce(new CarelogHttpError(401))
      .mockResolvedValueOnce(true);
    renderForm('edit', onSubmit);
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '수정 고객' } });
    fireEvent.change(screen.getByLabelText('고객 메모'), { target: { value: '수정 메모' } });

    submitForm();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '세션이 만료됐어요. 잠시 후 다시 시도해 주세요.',
    );

    submitForm();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit).toHaveBeenNthCalledWith(
      1,
      { displayName: '수정 고객', customerMemo: '수정 메모' },
      expect.objectContaining({ allowLeave: expect.any(Function) }),
    );
  });

  it('keeps the native submit disabled while saving and enables retry after failure', async () => {
    let rejectSave!: (error: Error) => void;
    const onSubmit = vi.fn(
      () =>
        new Promise<boolean>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    renderForm('create', onSubmit);
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '재시도 고객' } });
    const button = screen.getByRole('button', { name: '고객 추가' });
    expect(button).toHaveAttribute('type', 'submit');
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(button.closest('form')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '취소' })).toBeDisabled();
    submitForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    rejectSave(new Error('save failed'));
    await waitFor(() => expect(button).toBeEnabled());
    expect(button.closest('form')).toHaveAttribute('aria-busy', 'false');
    expect(screen.getByLabelText('고객 이름')).toHaveValue('재시도 고객');
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('executes create only once when submit events arrive back-to-back', () => {
    const onSubmit = renderForm();
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '한 번만 생성' } });
    const form = document.querySelector<HTMLFormElement>('[data-customer-form]');
    if (!form) throw new Error('Customer form was not rendered.');

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('executes edit only once when submit events arrive back-to-back', () => {
    const onSubmit = renderForm('edit');
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '한 번만 수정' } });
    const form = document.querySelector<HTMLFormElement>('[data-customer-form]');
    if (!form) throw new Error('Customer form was not rendered.');

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('keeps an unsaved draft across a form remount and clears it on cancel', () => {
    const onCancel = vi.fn();
    const view = render(<DraftFormHarness onCancel={onCancel} />);
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '보존된 고객' } });
    fireEvent.change(screen.getByLabelText('고객 메모'), { target: { value: '보존된 메모' } });

    view.rerender(<DraftFormHarness showForm={false} onCancel={onCancel} />);
    view.rerender(<DraftFormHarness onCancel={onCancel} />);
    expect(screen.getByLabelText('고객 이름')).toHaveValue('보존된 고객');
    expect(screen.getByLabelText('고객 메모')).toHaveValue('보존된 메모');

    fireEvent.click(screen.getByRole('button', { name: '취소' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    view.rerender(<DraftFormHarness showForm={false} onCancel={onCancel} />);
    view.rerender(<DraftFormHarness onCancel={onCancel} />);
    expect(screen.getByLabelText('고객 이름')).toHaveValue('');
    expect(screen.getByLabelText('고객 메모')).toHaveValue('');
  });

  it('keeps drafts independent for different customer identities', () => {
    const view = render(<DraftFormHarness />);
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '첫 고객 초안' } });

    view.rerender(
      <DraftFormHarness
        draftKey="edit:customer-b"
        initialValues={{ displayName: '두 번째 고객', customerMemo: '기존 메모' }}
      />,
    );

    expect(screen.getByLabelText('고객 이름')).toHaveValue('두 번째 고객');
    expect(screen.getByLabelText('고객 메모')).toHaveValue('기존 메모');
  });

  it('clears a draft after an accepted submit', () => {
    const onSubmit = vi.fn();
    const view = render(<DraftFormHarness onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText('고객 이름'), { target: { value: '제출 고객' } });
    submitForm();
    expect(onSubmit).toHaveBeenCalledTimes(1);

    view.rerender(<DraftFormHarness showForm={false} onSubmit={onSubmit} />);
    view.rerender(<DraftFormHarness onSubmit={onSubmit} />);
    expect(screen.getByLabelText('고객 이름')).toHaveValue('');
    expect(screen.getByLabelText('고객 메모')).toHaveValue('');
  });

  it('connects the label, error and invalid state of the name field (F1 Field contract)', () => {
    renderForm();
    const name = screen.getByLabelText('고객 이름');
    expect(name).not.toHaveAttribute('aria-invalid', 'true');

    submitForm();

    const alert = screen.getByRole('alert');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name.getAttribute('aria-describedby')?.split(' ')).toContain(alert.id);
    // 메모 필드는 오류와 연결되지 않는다.
    expect(screen.getByLabelText('고객 메모')).not.toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(name, { target: { value: '고객' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(name).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('keeps the typed values and shows a Notice (not a field error) when saving fails', async () => {
    const onSubmit = vi
      .fn<(values: CustomerFormValues) => Promise<boolean>>()
      .mockRejectedValueOnce(new CarelogHttpError(401));
    renderForm('create', onSubmit);
    const name = screen.getByLabelText('고객 이름');
    const memo = screen.getByLabelText('고객 메모');
    fireEvent.change(name, { target: { value: '입력 보존' } });
    fireEvent.change(memo, { target: { value: '메모 보존' } });
    submitForm();

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveAttribute('data-slot', 'notice');
    expect(name).toHaveValue('입력 보존');
    expect(memo).toHaveValue('메모 보존');
    expect(name).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: '고객 추가' }).closest('form')).toHaveAttribute(
      'aria-busy',
      'false',
    );
  });
});
