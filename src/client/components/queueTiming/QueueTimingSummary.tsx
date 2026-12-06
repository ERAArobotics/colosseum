import type { QueueEstimateModel } from '@shared/queueTiming';
import { formatMinutes } from './formatTiming';
import './queueTiming.css';

interface QueueTimingSummaryProps {
  model: QueueEstimateModel | null;
}

function describeModel(model: QueueEstimateModel): string[] {
  if (model.mode === 'default') {
    return [
      `No timing data yet, assuming ${formatMinutes(model.cycle_seconds)} per match`,
    ];
  }
  if (model.mode === 'throughput') {
    return [
      `A match is scored about every ${formatMinutes(model.cycle_seconds)}`,
      'call matches in the queue for per-table estimates',
    ];
  }
  const matches = model.sample_count === 1 ? 'match' : 'matches';
  return [
    `Avg. cycle ${formatMinutes(model.cycle_seconds)} (called to scored)`,
    `${model.parallelism} in parallel`,
    `last ${model.sample_count} ${matches}`,
  ];
}

export default function QueueTimingSummary({ model }: QueueTimingSummaryProps) {
  if (!model) return null;
  return (
    <div className="queue-timing-summary">
      <span className="queue-timing-summary-label">Timing</span>
      {describeModel(model).map((part) => (
        <span key={part} className="queue-timing-summary-part">
          {part}
        </span>
      ))}
    </div>
  );
}
