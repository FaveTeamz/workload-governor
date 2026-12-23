import { bulkIssueLookupSchema } from './issues';

describe('bulkIssueLookupSchema', () => {
  it('accepts a bounded list of positive integer issue IDs', () => {
    expect(bulkIssueLookupSchema.safeParse({ issue_ids: [1, 2, 2] }).success).toBe(true);
    expect(bulkIssueLookupSchema.safeParse({ issue_ids: Array.from({ length: 100 }, (_, i) => i + 1) }).success).toBe(true);
  });

  it('rejects lists over the query bound before service lookup', () => {
    expect(bulkIssueLookupSchema.safeParse({ issue_ids: Array.from({ length: 101 }, (_, i) => i + 1) }).success).toBe(false);
  });
});
