type Row = Record<string, unknown>;
type Query = {
  where: { id?: { in: string[] }; messageId?: { in: string[] } };
  select?: Record<string, unknown>;
};
type QueryMock = {
  mockImplementation(query: (args: Query) => Promise<unknown>): unknown;
};

type MessageReadMocks = Record<
  | "messageFindMany"
  | "attachmentFindMany"
  | "voiceGenerationJobFindMany"
  | "messageMetricsFindMany",
  QueryMock
>;
type RawQueryMock = {
  mockImplementation(
    query: (sql: TemplateStringsArray) => Promise<unknown>,
  ): unknown;
};
type ViewerReadMocks = {
  /** Only for reads that need no more than the user row. */
  userFindUnique?: QueryMock;
  preferencesFindUnique: QueryMock;
  queryRaw: RawQueryMock;
};

/** Returns only the selected columns, so tests notice an over-broad query. */
function pick(row: Row, select: Query["select"]): Row {
  if (!select) return row;
  return Object.fromEntries(
    Object.entries(row).filter(([column]) => select[column]),
  );
}

/** Serves nested message fixtures through the flat per-table queries. */
export function mockMessageReads(mocks: MessageReadMocks, messages: Row[]) {
  const serveRelation = (mock: QueryMock, relation: string) =>
    mock.mockImplementation(async ({ where, select }) =>
      messages
        .filter(({ id }) => where.messageId?.in.includes(id as string))
        .flatMap((message) =>
          [(message[relation] ?? []) as Row | Row[]]
            .flat()
            .map((row) => pick({ ...row, messageId: message.id }, select)),
        ),
    );

  mocks.messageFindMany.mockImplementation(async ({ where, select }) =>
    messages
      .filter(({ id }) => !where.id || where.id.in.includes(id as string))
      .map((message) => pick(message, select)),
  );
  serveRelation(mocks.attachmentFindMany, "attachments");
  serveRelation(mocks.voiceGenerationJobFindMany, "voiceGenerationJob");
  serveRelation(mocks.messageMetricsFindMany, "metrics");
}

/**
 * Serves the viewer's account, preferences and subscription. Every other raw
 * query returns `otherRows`.
 */
export function mockViewerReads(
  mocks: ViewerReadMocks,
  viewer:
    | (Row & { preferences?: Row | null; subscription?: Row | null })
    | null,
  otherRows: Row[] = [],
) {
  mocks.preferencesFindUnique.mockImplementation(async ({ select }) =>
    viewer?.preferences ? pick(viewer.preferences, select) : null,
  );

  const { preferences: _, subscription, ...user } = viewer ?? {};
  mocks.userFindUnique?.mockImplementation(async ({ select }) =>
    viewer ? pick(user, select) : null,
  );
  const account = {
    ...user,
    subscriptionStatus: subscription?.status ?? null,
    planId: subscription?.planId ?? null,
  };
  mocks.queryRaw.mockImplementation(async (sql) => {
    if (!sql.join("").includes('"Subscription"')) return otherRows;
    return viewer ? [account] : [];
  });
}
