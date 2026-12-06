import type { QueueEstimateItem } from '@shared/queueTiming';
import {
  formatEstimateRange,
  formatEstimatedCall,
  formatWait,
  isUpNow,
} from './formatTiming';
import './queueTiming.css';

interface QueueEstimateCellProps {
  estimate: QueueEstimateItem | undefined;
}

export default function QueueEstimateCell({
  estimate,
}: QueueEstimateCellProps) {
  if (!estimate) return <span className="queue-estimate-none">-</span>;

  const range = isUpNow(estimate) ? null : formatEstimateRange(estimate);
  const ahead =
    estimate.ahead === 1 ? '1 match ahead' : `${estimate.ahead} matches ahead`;
  const title = isUpNow(estimate)
    ? ahead
    : `${ahead}, in about ${formatWait(estimate.estimated_wait_seconds)}`;

  return (
    <span className="queue-estimate" title={title}>
      <span className="queue-estimate-time">
        {formatEstimatedCall(estimate)}
      </span>
      {range && <span className="queue-estimate-range">{range}</span>}
    </span>
  );
}
