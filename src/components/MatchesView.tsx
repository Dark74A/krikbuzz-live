import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { MatchMeta } from '../shared/types';
import { api } from '../lib/api';

interface MatchesViewProps {
  activeMatchId: string;
  onSelectMatch: (matchId: string) => void;
}

export function MatchesView({ activeMatchId, onSelectMatch }: MatchesViewProps) {
  const [matches, setMatches] = useState<MatchMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await api.listMatches();
        if (active) {
          setMatches(res.matches);
          setError(null);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load matches.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = window.setInterval(load, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <main className="mx-auto max-w-[960px] px-4 py-8 sm:px-6 space-y-6">
      <div className="space-y-1 border-b border-[var(--kb-border)] pb-4">
        <h1 className="text-[28px] font-bold tracking-tight text-[var(--kb-text)]">
          Live matches
        </h1>
        <p className="text-[14px] text-[var(--kb-muted)]">
          Select a match to open the live scorebook, ball-by-ball feed, predictions, and chat.
        </p>
      </div>

      {loading && matches.length === 0 && (
        <div className="space-y-4">
          <div className="h-24 rounded-xl bg-[var(--kb-surface)] animate-pulse" />
          <div className="h-24 rounded-xl bg-[var(--kb-surface)] animate-pulse" />
        </div>
      )}

      {error && (
        <p role="alert" className="text-[14px] text-[var(--kb-wicket)]">
          {error}
        </p>
      )}

      <div className="divide-y divide-[var(--kb-border)]">
        {matches.map((m) => {
          const batting = m.teams.find((t) => t.code === m.battingTeamCode) ?? m.teams[0];
          const bowling = m.teams.find((t) => t.code === m.bowlingTeamCode) ?? m.teams[1];
          const isCurrent = m.id === activeMatchId;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => onSelectMatch(m.id)}
              className="w-full text-left py-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between hover:bg-[var(--kb-surface)]/50 px-3 -mx-3 rounded-xl transition-colors"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-[13px] text-[var(--kb-muted)]">
                  <span>{m.paused ? 'Paused' : 'Live'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{m.venue}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">Match {m.currentLoop}</span>
                </div>
                <h2 className="text-[20px] font-bold text-[var(--kb-text)]">
                  {batting.name} vs {bowling.name}
                </h2>
                <div className="flex items-baseline gap-3 font-score">
                  <span className="text-[22px] font-bold text-[var(--kb-text)]">
                    {batting.code} {m.score.runs}/{m.score.wickets}
                  </span>
                  <span className="text-[15px] text-[var(--kb-muted)]">
                    ({m.score.oversText} ov) · RR {m.score.runRate.toFixed(2)}
                  </span>
                </div>
              </div>

              <span className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[var(--kb-primary)] whitespace-nowrap shrink-0">
                {isCurrent ? 'Return to match' : 'Open match'}
                <ArrowRight className="h-4 w-4" />
              </span>
            </button>
          );
        })}
      </div>
    </main>
  );
}
