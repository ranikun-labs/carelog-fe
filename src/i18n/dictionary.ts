import type { Locale } from '@/constants/routes';
import { en } from '@/i18n/messages/en';
import { ko } from '@/i18n/messages/ko';

export interface Messages {
  common: {
    appName: string;
    openApp: string;
    learnMore: string;
    changeLanguage: string;
  };
  navigation: {
    home: string;
    features: string;
    today: string;
    schedule: string;
    customers: string;
    followUps: string;
    ariaLabel: string;
  };
  public: {
    home: {
      eyebrow: string;
      title: string;
      description: string;
      example: string;
      exampleCustomer: string;
      exampleNote: string;
      exampleNoteText: string;
      exampleNext: string;
      exampleAction: string;
      sectionTitle: string;
      sectionDescription: string;
    };
    features: {
      title: string;
      description: string;
      items: readonly [string, string, string, string];
      details: readonly [string, string, string, string];
      closingTitle: string;
      closingDescription: string;
    };
  };
  app: {
    home: { title: string; description: string; customersAction: string };
  };
  assistant: {
    title: string;
    back: string;
    contextTitle: string;
    customerContext: string;
    plannedEventContext: string;
    occurredEventContext: string;
    suggestedTitle: string;
    suggestedActions: {
      customer: {
        recentFlow: string;
        nextQuestions: string;
        prepare: string;
        important: string;
      };
      plannedEvent: {
        prepare: string;
        questions: string;
        connect: string;
      };
      occurredEvent: {
        summarize: string;
        nextQuestions: string;
        followUp: string;
      };
    };
    questionLabel: string;
    questionPlaceholder: string;
    ask: string;
    loading: string;
    initialDescription: string;
    resultTitle: string;
    fixtureNotice: string;
    addToMemo: string;
    memoEditorTitle: string;
    memoPlaceholder: string;
    saveMemo: string;
    cancelMemo: string;
    savedCustomerMemo: string;
    savedEventMemo: string;
    saveError: string;
    errorTitle: string;
    errorDescription: string;
    retry: string;
    unavailableTitle: string;
    unavailableDescription: string;
    unavailableNowTitle: string;
    unavailableGoCustomers: string;
    unavailableGoSchedule: string;
    unavailableLater: string;
    questionUnavailablePlaceholder: string;
  };
  auth: {
    entry: {
      eyebrow: string;
      title: string;
      description: string;
      login: string;
      signup: string;
    };
    form: {
      back: string;
      loginTitle: string;
      loginDescription: string;
      signupTitle: string;
      signupDescription: string;
      name: string;
      email: string;
      secret: string;
      secretConfirmation: string;
      secretRule: string;
      showSecret: string;
      showSecretConfirmation: string;
      showSecretAction: string;
      accountRequired: string;
      accountTooLong: string;
      nameRequired: string;
      emailInvalid: string;
      secretRequired: string;
      secretLength: string;
      secretCharacters: string;
      secretBytes: string;
      retrySameAction: string;
      retrySameWarning: string;
      retryNewRequestWarning: string;
      secretMismatch: string;
      invalidCredentials: string;
      genericFailure: string;
      signupConflict: string;
      signupInvalid: string;
      signupUnavailable: string;
      signupRegisteredLoginRequired: string;
      submitting: string;
      loginAction: string;
      signupAction: string;
      haveAccount: string;
      needAccount: string;
      loginLink: string;
      signupLink: string;
    };
    bootstrap: {
      title: string;
      description: string;
      errorTitle: string;
      errorDescription: string;
      retry: string;
    };
    recovery: { title: string; description: string };
    operation: {
      forbiddenTitle: string;
      forbiddenDescription: string;
      serverTitle: string;
      serverDescription: string;
      networkTitle: string;
      networkDescription: string;
      genericTitle: string;
      genericDescription: string;
      retry: string;
      dismiss: string;
    };
    logoutNotice: { title: string; description: string };
    account: { entry: string; title: string; description: string; logout: string };
  };
  carelog: {
    validation: string;
    unauthorized: string;
    forbidden: string;
    notFound: string;
    conflict: string;
    server: string;
    network: string;
    protocol: string;
    loadNetwork: string;
    loadServer: string;
    cancelUnconfirmed: string;
    loadProtocol: string;
    configuration: string;
    unknown: string;
  };
  customers: {
    title: string;
    description: string;
    loadingLabel: string;
    add: string;
    emptyTitle: string;
    emptyDescription: string;
    firstCustomerAction: string;
    back: string;
    recentContact: string;
    detail: {
      title: string;
      contextTitle: string;
      contextUpdatedAt: string;
      edit: string;
      addEvent: string;
      askAssistant: string;
      upcomingTitle: string;
      noUpcoming: string;
      staleEvents: string;
      partialEvents: string;
      eventsLoaded: string;
      additionalUpcoming: string;
      overdueCount: string;
      overdueHint: string;
      memoTitle: string;
    };
    form: {
      createTitle: string;
      editTitle: string;
      displayName: string;
      displayNamePlaceholder: string;
      memo: string;
      memoPlaceholder: string;
      displayNameRequired: string;
      cancel: string;
      create: string;
      save: string;
    };
    import: { title: string };
    handoff: { title: string };
  };
  reviews: {
    detail: { title: string };
  };
  followUps: {
    title: string;
    description: string;
  };
  schedule: {
    title: string;
    description: string;
    weekStripLabel: string;
    today: string;
    hasEvents: string;
    overdueCueLabel: string;
    /** 정확히 1건일 때. */
    overdueCueLabelOne: string;
    /** 지난 일과 남은 일 사이의 현재 시각 선. */
    now: string;
    truncatedNotice: string;
    overdueBadge: string;
    overdueMeta: string;
    todayReturn: string;
    addEvent: string;
    emptyTitle: string;
    emptyDescription: string;
    emptyCustomersAction: string;
    emptyCustomersTitle: string;
    emptyCustomersDescription: string;
    emptyCustomersFirstAction: string;
    loadingLabel: string;
    errorTitle: string;
    errorDescription: string;
    retry: string;
    noEventsDate: string;
    noLoadedEventsDate: string;
    untitled: string;
    openEvent: string;
    unknownCustomer: string;
    meta: {
      planned: string;
      overdue: string;
      occurred: string;
      cancelled: string;
    };
  };
  eventCreate: {
    back: string;
    customerTitle: string;
    customerDescription: string;
    firstCustomerTitle: string;
    firstCustomerDescription: string;
    firstCustomerAction: string;
  };
  eventDetail: {
    back: string;
    customer: string;
    statusPlanned: string;
    statusCancelled: string;
    edit: string;
    cancel: string;
    prepareAssistant: string;
    askAboutRecord: string;
    markOccurred: string;
    confirmOccurrence: string;
    closeOccurrence: string;
    confirmOccurrenceAction: string;
    cancelConfirmTitle: string;
    cancelConfirmBody: string;
    cancelConfirmClose: string;
    cancelConfirmAction: string;
    scheduledTime: string;
    actualTime: string;
    time: string;
    memo: string;
  };
  leaveGuard: {
    title: string;
    description: string;
    stay: string;
    leave: string;
  };
  eventForm: {
    savedNotice: string;
    createTitle: string;
    editTitle: string;
    customer: string;
    kindLabel: string;
    planned: string;
    immediateOccurred: string;
    descriptor: string;
    descriptorPlaceholder: string;
    scheduledTime: string;
    occurredTime: string;
    originalScheduledPreserved: string;
    note: string;
    notePlaceholder: string;
    scheduledRequired: string;
    scheduledInPast: string;
    timeNonexistent: string;
    occurredRequired: string;
    cancel: string;
    create: string;
    save: string;
  };
  timeline: {
    title: string;
    empty: string;
    loadMore: string;
  };
  placeholder: {
    comingSoon: string;
  };
  settings: {
    title: string;
    description: string;
    currentLanguage: string;
    themeTitle: string;
    themeSystem: string;
    themeLight: string;
    themeDark: string;
    korean: string;
    english: string;
  };
  notFound: {
    title: string;
    description: string;
    action: string;
  };
}

type DotPaths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${DotPaths<T[K]>}`;
}[keyof T & string];

export type MessageKey = DotPaths<Messages>;
export const MESSAGES: Record<Locale, Messages> = { ko, en };

export function getMessages(locale: Locale): Messages {
  return MESSAGES[locale];
}
