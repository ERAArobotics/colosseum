import type { QueueEstimateItem } from '@shared/queueTiming';
import { useQueueEstimates } from '../../hooks/useQueueEstimates';
import { formatEstimatedCall } from './formatTiming';
import './queueTiming.css';

const MAX_ROWS = 8;
const POLL_INTERVAL_MS = 60_000;
/**
 * A queue nobody has touched for this long is not running (not started yet,
 * or a break); clock times for it would be wrong, so nothing is shown.
 */
const MAX_IDLE_MS = 30 * 60_000;

interface UpcomingCallsProps {
  eventId: number | null;
}

function teamsLabel(item: QueueEstimateItem): string {
  if (item.teams.length === 0) return 'TBD';
  return item.teams
    .map((team) =>
      [team.team_number == null ? null : `#${team.team_number}`, team.team_name]
        .filter(Boolean)
        .join(' '),
    )
    .join(' vs ');
}

export default function UpcomingCalls({ eventId }: UpcomingCallsProps) {
  const { model, items } = useQueueEstimates(eventId, null, POLL_INTERVAL_MS);

  if (!model || items.length === 0 || model.mode === 'default') return null;
  const lastActivity = model.last_activity_at
    ? Date.parse(model.last_activity_at)
    : null;
  if (lastActivity == null || Date.now() - lastActivity > MAX_IDLE_MS) {
    return null;
  }

  const shown = items.slice(0, MAX_ROWS);
  const remaining = items.length - shown.length;

  return (
    <section className="upcoming-calls" aria-label="Upcoming matches">
      <div className="upcoming-calls-header">
        <h3 className="upcoming-calls-title">Up next</h3>
        <span className="upcoming-calls-note">
          Estimated call times, they can shift
        </span>
      </div>
      <ol className="upcoming-calls-list">
        {shown.map((item) => (
          <li key={item.queue_item_id} className="upcoming-calls-row">
            <span className="upcoming-calls-time">
              {formatEstimatedCall(item)}
            </span>
            <span className="upcoming-calls-teams">{teamsLabel(item)}</span>
            <span className="upcoming-calls-match">{item.label}</span>
          </li>
        ))}
      </ol>
      {remaining > 0 && (
        <p className="upcoming-calls-more">and {remaining} more in the queue</p>
      )}
    </section>
  );
}
