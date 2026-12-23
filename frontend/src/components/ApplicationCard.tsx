import React, { useState } from 'react';
import { TTLExtensionButton } from './TTLExtensionButton';

export interface ApplicationCardProps {
  contributorAddress: string;
  orgId: string;
  issueId: number;
  title: string;
  submittedAtTimestamp: number;
  initialExpiryTimestamp?: number;
  expiryIsEstimated?: boolean;
  nearExpiryThresholdSeconds?: number;
  onExtendTTLContractCall: (contributor: string, orgId: string, issueId: number) => Promise<boolean>;
}

export const ApplicationCard: React.FC<ApplicationCardProps> = ({
  contributorAddress,
  orgId,
  issueId,
  title,
  submittedAtTimestamp,
  initialExpiryTimestamp,
  expiryIsEstimated = false,
  nearExpiryThresholdSeconds = 86400,
  onExtendTTLContractCall,
}) => {
  const [expiryTimestamp, setExpiryTimestamp] = useState<number | undefined>(initialExpiryTimestamp);

  const downloadCalendarEvent = () => {
    if (expiryTimestamp === undefined || !Number.isFinite(expiryTimestamp) || expiryTimestamp <= 0) return;
    const escapeText = (value: string) => value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
    const formatUtc = (timestamp: number) => new Date(timestamp * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const now = formatUtc(Date.now() / 1000);
    const expiry = formatUtc(expiryTimestamp);
    const uid = `application-${encodeURIComponent(orgId)}-${issueId}-${encodeURIComponent(contributorAddress)}@workload-governor`;
    const description = expiryIsEstimated ? 'Estimated expiry time' : 'Application expiry time';
    const ics = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Workload Governor//Application Expiry//EN',
      'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${now}`, `DTSTART:${expiry}`, `DTEND:${expiry}`,
      `SUMMARY:${escapeText(`#${issueId}: ${title}`)}`, `DESCRIPTION:${description}`, 'END:VEVENT', 'END:VCALENDAR', '',
    ].join('\r\n');
    const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `application-${issueId}-expiry.ics`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleExtend = async (contributor: string, org: string, id: number): Promise<boolean> => {
    const success = await onExtendTTLContractCall(contributor, org, id);
    if (success) {
      // Extend TTL display by 7 days (604,800 seconds) upon successful contract execution
      setExpiryTimestamp((prev) => prev === undefined ? undefined : prev + 604800);
    }
    return success;
  };

  return (
    <div className="application-card border rounded-xl p-5 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
      <div className="flex justify-between items-start">
        <div>
          <span className="text-xs font-semibold px-2.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300">
            {orgId}
          </span>
          <h3 className="text-lg font-bold mt-1 text-slate-900 dark:text-slate-100">
            #{issueId}: {title}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Submitted {new Date(submittedAtTimestamp * 1000).toLocaleDateString()}
          </p>
        </div>
      </div>

      <button type="button" onClick={downloadCalendarEvent} disabled={expiryTimestamp === undefined || !Number.isFinite(expiryTimestamp) || expiryTimestamp <= 0}
        className="text-sm font-medium text-blue-700 dark:text-blue-300 disabled:text-slate-400 disabled:cursor-not-allowed">
        Download expiry reminder (.ics)
      </button>

      <TTLExtensionButton
        contributorAddress={contributorAddress}
        orgId={orgId}
        issueId={issueId}
        expiryTimestamp={expiryTimestamp ?? 0}
        nearExpiryThresholdSeconds={nearExpiryThresholdSeconds}
        onExtendTTL={handleExtend}
      />
    </div>
  );
};
