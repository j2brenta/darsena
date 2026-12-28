type Schema = Record<string, unknown>;
const str = (description: string): Schema => ({ type: 'string', description });
const obj = (properties: Record<string, Schema>, required = Object.keys(properties)): Schema => ({ type: 'object', properties, required });
const arr = (items: Schema, description = ''): Schema => ({ type: 'array', items, description });

const place = obj({ file: str('Path in the repo'), line: { type: 'integer', description: 'Line number as the file is now' }, note: str('What to notice there, in a few words') });
const cited = (description: string): Schema => arr(obj({ file: str('Path in the repo'), start: { type: 'integer' }, end: { type: 'integer' }, note: str('What these lines show, in a few words') }), description);

const question = obj({
  problem: str('The question in one or two plain sentences, readable without opening the ticket.'),
  context: str('What the human must know to decide: what you found in the repo or ticket, and what depends on the answer.'),
  options: { ...arr(obj({ label: str('Short name of the approach'), detail: str('What it means, with its main advantage and risk') })), minItems: 2, maxItems: 4 },
  recommended: { type: 'integer', description: 'Index of the option you recommend, starting at 0' },
  reason: str('Why you recommend it, in one sentence'),
  places: { ...arr(place, 'Lines the human should see to decide. They are shown next to the question. Empty if the repo says nothing about it'), maxItems: 4 },
});
const questions = { ...arr(question, 'Only with status needs_input'), maxItems: 5 };
const finding = obj({
  severity: { type: 'string', enum: ['must_fix', 'nit'] },
  file: str('Path in the repo, or empty'), line: { type: 'integer', description: 'Line number, or 0' },
  title: str('The problem in one line'), detail: str('Why it is wrong, a concrete case that breaks, and what would fix it'),
});

const withStatus = (statuses: string[], props: Record<string, Schema>): Schema =>
  ({ type: 'object', properties: { status: { type: 'string', enum: statuses }, summary: str('What you did or found, in one to three sentences'), ...props }, required: ['status', 'summary'] });

export const SCHEMAS = {
  fetch: withStatus(['done', 'not_found'], {
    key: str('Ticket key, such as ABC-123'), title: str('Title, copied exactly'), url: str('Link to the ticket'),
    body: str('Full description, copied word for word as Markdown, including code blocks'),
    comments: str('All comments as Markdown with author and date, copied word for word; empty if none'),
  }),
  validate: withStatus(['done', 'needs_input'], {
    requirements: arr(obj({ id: str('R1, R2, ...'), text: str('One checkable requirement') })), questions,
  }),
  tests: withStatus(['done', 'needs_input'], {
    test_files: arr(str('Path of a test file you created or changed')),
    stub_files: arr(str('Path of a non-test file you created or changed so the tests can load')),
    coverage: arr(obj({ requirement: str('Requirement id'), tests: str('Names of the tests that cover it, or why no automated test can') })),
    questions,
  }),
  build: withStatus(['done', 'needs_input', 'needs_test_change'], {
    change: str('With status done: the whole change as it stands now, in two to five plain sentences for the pull request. Not only what you did this turn'),
    questions,
    test_change: obj({ files: arr(str('Path of the locked test file')), problem: str('Why the test is wrong'), proposal: str('The exact change you want to make'), places: { ...arr(place, 'The wrong lines in the test, and code that shows why they are wrong'), maxItems: 4 } }),
  }),
  review: withStatus(['done', 'needs_input'], {
    findings: arr(finding),
    requirements: arr(obj({ id: str('Requirement id'), met: { type: 'boolean' }, evidence: str('In one or two plain sentences: how the code meets it, or what is missing'),
      code: cited('The narrowest lines that implement it, read from the files as they are now. Empty if there are none'),
      tests: cited('The tests that would fail without it. Empty if there are none') })),
    questions,
  }),
  test_review: withStatus(['done', 'needs_input'], { findings: arr(finding, 'Missing or wrong cases'), questions }),
};
export type SchemaName = keyof typeof SCHEMAS;
