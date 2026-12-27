import { BallRecord, MatchMeta, PredictionRecord } from '../shared/types';
import { ConnectionState } from '../lib/useMatchStream';
import { OverStrip } from './OverStrip';

interface ScoreBandProps {
  match: MatchMeta;
  currentOverBalls: BallRecord[];
  activePrediction?: PredictionRecord | null;
  connectionState: ConnectionState;
  caughtUpCount: number;
  wicketFlashKey: number;
}

export function ScoreBand({
  match,
  currentOverBalls,
  activePrediction,
  connectionState,
  caughtUpCount,
  wicketFlashKey,
}: ScoreBandProps) {
  const battingTeam = match.teams.find((t) => t.code === match.battingTeamCode) ?? match.teams[0];
  const bowlingTeam = match.teams.find((t) => t.code === match.bowlingTeamCode) ?? match.teams[1];
  const needRuns =
    match.score.target !== null
      ? Math.max(0, match.score.target - match.score.runs)
      : null;
  const ballsLeft = Math.max(0, 120 - match.score.legalBalls);

  const connectionLabel =
    connectionState === 'connected'
      ? 'Live'
      : connectionState === 'connecting'
        ? 'Connecting'
        : connectionState === 'reconnecting'
          ? 'Reconnecting'
          : 'Offline';

  return (
    <section
      key={wicketFlashKey > 0 ? `flash-${wicketFlashKey}` : 'stable'}
      className={`border-b border-[var(--kb-border)] bg-[var(--kb-bg)] ${
        wicketFlashKey > 0 ? 'animate-wicket-flash' : ''
      }`}
    >
      <div className="mx-auto max-w-[1440px] px-3.5 py-3.5 sm:px-6 sm:py-5 flex flex-col gap-3 sm:gap-4">
        {/* Top line: Teams + Venue + Live state */}
        <div className="flex items-center justify-between gap-2 text-[12px] sm:text-[13px] text-[var(--kb-muted)]">
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
            <span className="font-semibold text-[var(--kb-text)] truncate sm:hidden">
              {battingTeam.shortName} vs {bowlingTeam.shortName}
            </span>
            <span className="hidden sm:inline font-semibold text-[var(--kb-text)] truncate">
              {battingTeam.name} vs {bowlingTeam.name}
            </span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline truncate">{match.venue}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums whitespace-nowrap">
              Inn {match.currentInnings}
            </span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline tabular-nums whitespace-nowrap">
              Match {match.currentLoop}
            </span>
          </div>

          <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
            {caughtUpCount > 0 && (
              <span className="text-[var(--kb-primary)] font-medium">
                Caught up {caughtUpCount} ball{caughtUpCount === 1 ? '' : 's'} ·
              </span>
            )}
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--kb-text)]">
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${
                  connectionState === 'connected'
                    ? 'bg-[var(--kb-primary)]'
                    : connectionState === 'reconnecting'
                      ? 'bg-[var(--kb-six)]'
                      : 'bg-[var(--kb-wicket)]'
                }`}
              />
              {match.paused ? 'Paused' : connectionLabel}
            </span>
          </div>
        </div>

        {/* Hero score row + active pair */}
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <div className="flex items-baseline gap-2">
              <span className="font-narrow text-[16px] sm:text-[20px] font-bold text-[var(--kb-muted)]">
                {battingTeam.code}
              </span>
              <span className="font-score text-[38px] sm:text-[48px] font-bold leading-none tracking-tight text-[var(--kb-text)]">
                {match.score.runs}/{match.score.wickets}
              </span>
              <span className="font-score text-[18px] sm:text-[20px] font-semibold text-[var(--kb-muted)]">
                ({match.score.oversText})
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-[var(--kb-muted)] font-narrow">
              <span>
                RR <strong className="text-[var(--kb-text)]">{match.score.runRate.toFixed(2)}</strong>
              </span>
              {match.firstInningsScore && (
                <span>
                  1st inn <strong className="text-[var(--kb-text)]">{match.firstInningsScore.runs}/{match.firstInningsScore.wickets}</strong>
                </span>
              )}
              {match.score.target !== null && (
                <span>
                  Target <strong className="text-[var(--kb-text)]">{match.score.target}</strong>
                </span>
              )}
              {match.score.requiredRate !== null && !match.score.matchComplete && (
                <span>
                  RRR <strong className="text-[var(--kb-primary)]">{match.score.requiredRate.toFixed(2)}</strong>
                </span>
              )}
            </div>
          </div>

          {/* Right side: current crease context or result */}
          <div className="text-[13px] sm:text-[14px] text-[var(--kb-muted)] flex flex-wrap items-center gap-x-3 gap-y-1">
            {match.score.resultText ? (
              <span className="font-semibold text-[var(--kb-primary)]">
                {match.score.resultText}
              </span>
            ) : needRuns !== null ? (
              <span>
                Need <strong className="text-[var(--kb-text)] tabular-nums">{needRuns}</strong> off{' '}
                <strong className="text-[var(--kb-text)] tabular-nums">{ballsLeft}</strong> balls
              </span>
            ) : (
              <span>First innings in progress</span>
            )}
            <span aria-hidden="true">·</span>
            <span className="truncate">
              {match.striker.split(' ').slice(-1)[0]}* &amp; {match.nonStriker.split(' ').slice(-1)[0]}
            </span>
            <span aria-hidden="true" className="hidden lg:inline">·</span>
            <span className="hidden lg:inline">Bowler: {match.bowler}</span>
          </div>
        </div>

        {/* Signature motif: Over Strip */}
        <div className="pt-3 border-t border-[var(--kb-border)]">
          <OverStrip
            overNumber={match.currentOver}
            balls={currentOverBalls}
            activePrediction={activePrediction}
          />
        </div>
      </div>
    </section>
  );
}
