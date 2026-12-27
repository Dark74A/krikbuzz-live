import { useState } from 'react';
import { InningsScorecard } from '../shared/types';
import { ConnectionState } from '../lib/useMatchStream';

interface ScorecardPanelProps {
  scorecards: InningsScorecard[];
  connectionState: ConnectionState;
  lastUpdatedAt: string | null;
}

export function ScorecardPanel({
  scorecards,
  connectionState,
  lastUpdatedAt,
}: ScorecardPanelProps) {
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(
    scorecards.length > 1 ? 2 : 1
  );

  const activeCard =
    scorecards.find((s) => s.innings === selectedInnings) ??
    scorecards[scorecards.length - 1];

  if (!activeCard) {
    return (
      <div className="py-6 space-y-3">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div
            key={idx}
            className="h-7 rounded bg-[var(--kb-surface)] animate-pulse"
          />
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header & innings switcher */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--kb-border)]">
        <h2 className="text-[16px] font-bold text-[var(--kb-text)]">Scorecard</h2>
        {scorecards.length > 1 && (
          <div
            className="flex items-center gap-1 bg-[var(--kb-surface)] p-1 rounded-lg"
            role="tablist"
            aria-label="Innings scorecard"
          >
            {scorecards.map((sc) => (
              <button
                key={sc.innings}
                type="button"
                role="tab"
                aria-selected={activeCard.innings === sc.innings}
                onClick={() => setSelectedInnings(sc.innings)}
                className={`min-h-[34px] px-2.5 text-[12px] font-semibold rounded-md whitespace-nowrap transition-colors ${
                  activeCard.innings === sc.innings
                    ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                    : 'text-[var(--kb-muted)] hover:text-[var(--kb-text)]'
                }`}
              >
                {sc.battingTeam.code}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Offline freshness notice */}
      {(connectionState === 'offline' || connectionState === 'reconnecting') && lastUpdatedAt && (
        <p className="text-[13px] text-[var(--kb-muted)]">
          Showing last saved scorecard from{' '}
          {new Date(lastUpdatedAt).toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })}
          .
        </p>
      )}

      {/* Batting Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[var(--kb-border)] text-[12px] text-[var(--kb-muted)] font-medium">
              <th className="py-2 pr-2 font-medium">Batter</th>
              <th className="py-2 px-1.5 text-right font-medium">R</th>
              <th className="py-2 px-1.5 text-right font-medium">B</th>
              <th className="py-2 px-1.5 text-right font-medium">4s</th>
              <th className="py-2 px-1.5 text-right font-medium">6s</th>
              <th className="py-2 pl-1.5 text-right font-medium">SR</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--kb-border)] text-[13px]">
            {activeCard.batters
              .filter((b) => b.didBat)
              .map((b) => (
                <tr key={b.name} className="align-top">
                  <td className="py-2.5 pr-2">
                    <div className="font-semibold text-[var(--kb-text)] leading-snug">
                      {b.name}
                      {b.isStriker ? '*' : ''}
                    </div>
                    <div className="text-[12px] text-[var(--kb-muted)] leading-snug">
                      {b.dismissal}
                    </div>
                  </td>
                  <td className="py-2.5 px-1.5 text-right font-score font-bold text-[15px] text-[var(--kb-text)]">
                    {b.runs}
                  </td>
                  <td className="py-2.5 px-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                    {b.balls}
                  </td>
                  <td className="py-2.5 px-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                    {b.fours}
                  </td>
                  <td className="py-2.5 px-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                    {b.sixes}
                  </td>
                  <td className="py-2.5 pl-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                    {b.strikeRate.toFixed(0)}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {/* Extras & Partnership summary lines */}
      <div className="flex flex-col gap-2 py-3 border-y border-[var(--kb-border)] text-[13px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--kb-muted)]">Extras</span>
          <span className="tabular-nums font-medium text-[var(--kb-text)]">
            {activeCard.extras.total} (wd {activeCard.extras.wides}, nb {activeCard.extras.noBalls}, b {activeCard.extras.byes}, lb {activeCard.extras.legByes})
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--kb-muted)]">Total</span>
          <span className="font-score font-bold text-[15px] text-[var(--kb-text)]">
            {activeCard.runs}/{activeCard.wickets} ({activeCard.oversText})
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--kb-muted)]">Partnership</span>
          <span className="tabular-nums text-[var(--kb-text)]">
            {activeCard.partnership.runs} ({activeCard.partnership.balls})
          </span>
        </div>
      </div>

      {/* Bowling Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[var(--kb-border)] text-[12px] text-[var(--kb-muted)] font-medium">
              <th className="py-2 pr-2 font-medium">Bowler</th>
              <th className="py-2 px-1.5 text-right font-medium">O</th>
              <th className="py-2 px-1.5 text-right font-medium">M</th>
              <th className="py-2 px-1.5 text-right font-medium">R</th>
              <th className="py-2 px-1.5 text-right font-medium">W</th>
              <th className="py-2 pl-1.5 text-right font-medium">Econ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--kb-border)] text-[13px]">
            {activeCard.bowlers.map((bw) => (
              <tr key={bw.name}>
                <td className="py-2 pr-2 font-medium text-[var(--kb-text)]">
                  {bw.name}
                  {bw.isCurrent ? '*' : ''}
                </td>
                <td className="py-2 px-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                  {bw.oversText}
                </td>
                <td className="py-2 px-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                  {bw.maidens}
                </td>
                <td className="py-2 px-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                  {bw.runs}
                </td>
                <td className="py-2 px-1.5 text-right font-score font-bold text-[15px] text-[var(--kb-text)]">
                  {bw.wickets}
                </td>
                <td className="py-2 pl-1.5 text-right tabular-nums text-[var(--kb-muted)]">
                  {bw.economy.toFixed(2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Fall of Wickets */}
      {activeCard.fallOfWickets.length > 0 && (
        <div className="pt-2 border-t border-[var(--kb-border)]">
          <h3 className="text-[13px] font-semibold text-[var(--kb-text)] mb-2">
            Fall of wickets
          </h3>
          <p className="text-[13px] leading-relaxed text-[var(--kb-muted)] tabular-nums">
            {activeCard.fallOfWickets
              .map(
                (f) =>
                  `${f.wicketNumber}-${f.score} (${f.batter.split(' ').slice(-1)[0]}, ${f.overText})`
              )
              .join(' · ')}
          </p>
        </div>
      )}
    </div>
  );
}
