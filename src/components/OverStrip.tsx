import { formatBallBadge, computeOverRuns, isLegalDelivery } from '../shared/scoring';
import { BallRecord, PredictionRecord } from '../shared/types';

interface OverStripProps {
  overNumber: number;
  balls: BallRecord[];
  activePrediction?: PredictionRecord | null;
}

function getSlotStyle(ball: BallRecord): {
  bg: string;
  fg: string;
  border: string;
} {
  if (ball.wicketType !== 'none') {
    return {
      bg: 'bg-[var(--kb-wicket)]',
      fg: 'text-[var(--kb-wicket-ink)]',
      border: 'border-transparent',
    };
  }
  if (ball.runsBat === 6) {
    return {
      bg: 'bg-[var(--kb-six)]',
      fg: 'text-[var(--kb-six-ink)]',
      border: 'border-transparent',
    };
  }
  if (ball.runsBat === 4) {
    return {
      bg: 'bg-[var(--kb-primary)]',
      fg: 'text-[var(--kb-primary-ink)]',
      border: 'border-transparent',
    };
  }
  if (ball.extraType === 'wide' || ball.extraType === 'no_ball') {
    return {
      bg: 'bg-[var(--kb-surface)]',
      fg: 'text-[var(--kb-text)]',
      border: 'border-[var(--kb-border)] border-dashed',
    };
  }
  if (ball.runsBat === 0 && ball.runsExtra === 0) {
    return {
      bg: 'bg-[var(--kb-surface)]',
      fg: 'text-[var(--kb-muted)]',
      border: 'border-[var(--kb-border)]',
    };
  }
  return {
    bg: 'bg-[var(--kb-surface)]',
    fg: 'text-[var(--kb-text)]',
    border: 'border-[var(--kb-border)]',
  };
}

export function OverStrip({ overNumber, balls, activePrediction }: OverStripProps) {
  const overRuns = computeOverRuns(balls);
  const legalCount = balls.filter((b) => isLegalDelivery(b.extraType)).length;
  const remainingSlots = Math.max(0, 6 - legalCount);

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      {/* Mobile label row */}
      <div className="flex items-center justify-between gap-2 sm:hidden text-[13px]">
        <span className="font-narrow font-semibold text-[var(--kb-muted)] whitespace-nowrap">
          Over {overNumber}
        </span>
        <div className="flex items-center gap-2 whitespace-nowrap">
          <span className="font-narrow font-semibold text-[var(--kb-text)]">
            {overRuns} run{overRuns === 1 ? '' : 's'}
          </span>
          {activePrediction && (
            <>
              <span aria-hidden="true" className="text-[var(--kb-muted)]">·</span>
              <span className="font-narrow text-[var(--kb-primary)] font-semibold">
                Pick {activePrediction.bucket}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2" aria-label={`Over ${overNumber} deliveries`}>
        <span className="hidden sm:inline font-narrow text-[13px] font-semibold text-[var(--kb-muted)] mr-1 whitespace-nowrap shrink-0">
          Over {overNumber}
        </span>

        {/* Render every delivery in chronological order, squeezing extras inline */}
        <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          {balls.map((ball) => {
            const label = formatBallBadge(ball);
            const isExtra = !isLegalDelivery(ball.extraType);
            const style = getSlotStyle(ball);
            return (
              <div
                key={ball.seq}
                title={`Over ${ball.over}.${ball.ball}: ${ball.commentary ?? label}`}
                className={`animate-ball-drop flex items-center justify-center border font-score font-bold select-none ${
                  isExtra
                    ? 'h-8 min-w-[28px] sm:min-w-[30px] px-1.5 rounded-md text-[11px]'
                    : 'h-9 min-w-[36px] sm:h-10 sm:min-w-[40px] px-1.5 sm:px-2 rounded-lg text-[14px] sm:text-[15px]'
                } ${style.bg} ${style.fg} ${style.border}`}
              >
                {label}
              </div>
            );
          })}

          {Array.from({ length: remainingSlots }).map((_, idx) => (
            <div
              key={`empty-${idx}`}
              aria-hidden="true"
              className="h-9 w-9 sm:h-10 sm:w-10 rounded-lg border border-dashed border-[var(--kb-border)] bg-transparent"
            />
          ))}
        </div>
      </div>

      {/* Desktop/Tablet running over total & active prediction comparison */}
      <div className="hidden sm:flex items-center gap-3 text-[13px] whitespace-nowrap shrink-0">
        <span className="font-narrow font-semibold text-[var(--kb-text)]">
          {overRuns} run{overRuns === 1 ? '' : 's'} this over
        </span>
        {activePrediction && (
          <>
            <span aria-hidden="true" className="text-[var(--kb-muted)]">·</span>
            <span className="font-narrow text-[var(--kb-primary)] font-semibold">
              Your pick {activePrediction.bucket}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
