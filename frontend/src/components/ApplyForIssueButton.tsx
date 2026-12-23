import React, { useId, useState } from 'react';
import './ApplyForIssueButton.css';

export interface ApplyForIssueButtonProps {
  contributorAddress: string | null;
  orgId: string;
  issueId: number;
  globalAppCount: number | null | undefined;
  loading?: boolean;
  maxGlobalLimit?: number; // default: 15
  onApplyContractCall: (contributor: string, orgId: string, issueId: number) => Promise<boolean>;
  onStateChanged?: () => void;
}

export const ApplyForIssueButton: React.FC<ApplyForIssueButtonProps> = ({
  contributorAddress,
  orgId,
  issueId,
  globalAppCount,
  loading = false,
  maxGlobalLimit = 15,
  onApplyContractCall,
  onStateChanged,
}) => {
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const reasonId = useId();
  const checking = loading || globalAppCount == null;
  const atLimit = globalAppCount != null && globalAppCount >= maxGlobalLimit;
  const disconnected = !contributorAddress?.trim();
  const disabled = disconnected || checking || atLimit || isSubmitting;

  let label = 'Apply for Issue';
  let reason: React.ReactNode = null;
  if (isSubmitting) {
    label = 'Applying…';
    reason = 'Submitting your application. Please wait for confirmation.';
  } else if (disconnected) {
    reason = <>Connect your wallet to apply. <a href="/#/">Open the dashboard</a> and choose Connect Wallet.</>;
  } else if (checking) {
    label = 'Checking eligibility…';
    reason = 'Checking your pending applications. This button will update automatically.';
  } else if (atLimit) {
    label = `Apply Disabled (${globalAppCount}/${maxGlobalLimit})`;
    reason = <>You’ve reached the limit of {maxGlobalLimit} pending applications. Withdraw one before applying again. <a href="/#/issues">Review issues</a></>;
  }

  const handleApply = async () => {
    if (disabled || !contributorAddress) return;

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const success = await onApplyContractCall(contributorAddress, orgId, issueId);
      if (success) {
        if (onStateChanged) onStateChanged();
      } else {
        setErrorMessage('Failed to submit application.');
      }
    } catch {
      setErrorMessage('Contract error submitting application.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="issue-application">
      <button
        type="button"
        className="btn btn-primary"
        disabled={disabled}
        aria-busy={isSubmitting || (!disconnected && checking)}
        aria-describedby={reason || errorMessage ? reasonId : undefined}
        aria-label={disabled ? undefined : `Apply for issue ${issueId} in ${orgId}`}
        onClick={handleApply}
      >
        {label}
      </button>
      <div id={reasonId} role="status">
        {reason || errorMessage}
      </div>
    </div>
  );
};
