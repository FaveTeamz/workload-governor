import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApplicationCard } from '../ApplicationCard';

describe('ApplicationCard calendar download', () => {
  const props = {
    contributorAddress: 'GABC', orgId: 'sample-org', issueId: 42,
    title: 'Fix, improve; and ship\\it\nsoon', submittedAtTimestamp: 1_700_000_000,
    initialExpiryTimestamp: 1_800_000_000, onExtendTTLContractCall: vi.fn().mockResolvedValue(true),
  };

  it('downloads a UTC event with escaped title, estimated marker, and stable UID', async () => {
    let content = '';
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const reader = new FileReader();
      reader.onload = () => { content = String(reader.result); };
      reader.readAsText(blob as Blob);
      return 'blob:expiry';
    });
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ApplicationCard {...props} expiryIsEstimated />);
    const download = screen.getByRole('button', { name: /download expiry reminder/i });
    fireEvent.click(download);
    await vi.waitFor(() => expect(content).toContain('SUMMARY:#42: Fix\\, improve\\; and ship\\\\it\\nsoon'));
    expect(content).toContain('DTSTART:20270115T080000Z');
    expect(content).toContain('DESCRIPTION:Estimated expiry time');
    const firstUid = content.match(/UID:.+/)?.[0];
    fireEvent.click(download);
    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    expect(content.match(/UID:.+/)?.[0]).toBe(firstUid);
    expect(click).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    createObjectURL.mockRestore(); revokeObjectURL.mockRestore(); click.mockRestore();
  });

  it('disables download when expiry is unavailable', () => {
    render(<ApplicationCard {...props} initialExpiryTimestamp={undefined} />);
    expect(screen.getByRole('button', { name: /download expiry reminder/i })).toBeDisabled();
  });
});
