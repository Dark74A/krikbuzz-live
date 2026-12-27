import { Fragment } from 'react';
import { formatBallBadge } from '../shared/scoring';
import { BallRecord, InningsSummary } from '../shared/types';

interface BallFeedProps {
  balls: BallRecord[];
  loading: boolean;
  summaries?: InningsSummary[];
}

function ballTone(ball: BallRecord): string {
  if (ball.wicketType !== 'none') {
    return 'bg-[var(--kb-wicket)] text-[var(--kb-wicket-ink)]';
  }
  if (ball.runsBat === 6) {
    return 'bg-[var(--kb-six)] text-[var(--kb-six-ink)]';
  }
  if (ball.runsBat === 4) {
    return 'bg-[var(--kb-primary)] text-[var(--kb-primary-ink)]';
  }
  return 'bg-[var(--kb-surface)] text-[var(--kb-text)] border border-[var(--kb-border)]';
}

export function BallFeed({ balls, loading, summaries = [] }: BallFeedProps) {
  if (loading && balls.length === 0) {
    return (
      <div className="space-y-4 py-4">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div key={idx} className="flex gap-3 items-start">
            <div className="h-9 w-9 rounded-lg bg-[var(--kb-surface)] animate-pulse shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-24 rounded bg-[var(--kb-surface)] animate-pulse" />
              <div className="h-4 w-full rounded bg-[var(--kb-surface)] animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (balls.length === 0) {
    return (
      <div className="py-12 text-center text-[15px] text-[var(--kb-muted)]">
        Waiting for the first ball.
      </div>
    );
  }

  // Group deliveries by (loop, innings, over) in a single O(n) pass
  const overRunsMap = new Map<string, number>();
  for (const b of balls) {
    const k = `${b.loop}-${b.innings}-${b.over}`;
    overRunsMap.set(k, (overRunsMap.get(k) ?? 0) + b.runsBat + b.runsExtra);
  }

  return (
    <div className="flex flex-col">
      <div className="flex items-center pb-2 border-b border-[var(--kb-border)]">
        <h2 className="text-[16px] font-bold text-[var(--kb-text)]">
          Commentary
        </h2>
      </div>

      <div className="divide-y divide-[var(--kb-border)]">
        {balls.map((ball, index) => {
          const prev = balls[index - 1];
          const showOverBreak =
            !prev ||
            prev.over !== ball.over ||
            prev.innings !== ball.innings ||
            prev.loop !== ball.loop;
          const overKey = `${ball.loop}-${ball.innings}-${ball.over}`;
          const summary = summaries.find((item) => item.loop === ball.loop && item.innings === ball.innings);
          const badge = formatBallBadge(ball);

          return (
            <Fragment key={ball.seq}>
              {showOverBreak && (
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2.5 bg-[var(--kb-surface)]/60 px-2.5 text-[13px] font-narrow">
                  <span className="font-bold text-[var(--kb-text)] whitespace-nowrap">
                    Innings {ball.innings} · Over {ball.over}
                  </span>
                  <span className="text-[var(--kb-muted)] tabular-nums truncate max-w-full">
                    {ball.bowler} · {overRunsMap.get(overKey) ?? 0} runs
                  </span>
                </div>
              )}

              {summary && (!prev || prev.innings !== ball.innings || prev.loop !== ball.loop) && (
                <aside className="my-3 rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] p-3 sm:p-4">
                  <h3 className="text-[13px] font-bold text-[var(--kb-primary)] mb-1">
                    Innings {summary.innings} recap
                  </h3>
                  <p className="text-[14px] leading-relaxed text-[var(--kb-text)]">{summary.text}</p>
                </aside>
              )}

              <article
                className={`animate-message-settle flex items-start gap-2.5 sm:gap-3 py-3.5 px-1.5 sm:px-2 ${
                  ball.wicketType !== 'none'
                    ? 'bg-[var(--kb-wicket-bg)]/40 rounded-lg'
                    : ''
                }`}
              >
                <div className="flex flex-col items-center gap-1 shrink-0 w-12">
                  <span className="font-score text-[13px] font-semibold text-[var(--kb-muted)]">
                    {ball.over - 1}.{ball.legalBallInOver}
                  </span>
                  <span
                    className={`inline-flex items-center justify-center min-w-[36px] h-8 px-1.5 rounded-lg font-score font-bold text-[14px] ${ballTone(
                      ball
                    )}`}
                  >
                    {badge}
                  </span>
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 text-[13px] text-[var(--kb-muted)]">
                    <span className="font-semibold text-[var(--kb-text)]">
                      {ball.bowler} to {ball.batter}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-score font-semibold text-[var(--kb-text)]">
                      {ball.scoreAfter.runs}/{ball.scoreAfter.wickets}
                    </span>
                  </div>
                  <p className="text-[15px] leading-relaxed text-[var(--kb-text)]">
                    {ball.commentary}
                  </p>
                </div>
              </article>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
