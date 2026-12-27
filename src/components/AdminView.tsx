import { useState } from 'react';
import { Pause, Play, RotateCcw, Zap } from 'lucide-react';
import { MatchMeta, PublicUser, SimulateAction } from '../shared/types';
import { api, ApiError } from '../lib/api';

interface AdminViewProps {
  match: MatchMeta | null;
  user: PublicUser | null;
  onRequireAuth: () => void;
}

export function AdminView({ match, user, onRequireAuth }: AdminViewProps) {
  const [actionBusy, setActionBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const triggerAction = async (action: SimulateAction, label: string) => {
    if (!match) return;
    setActionBusy(true);
    setNotice(null);
    try {
      await api.simulate(match.id, action);
      setNotice({ kind: 'success', text: `${label} applied to ${match.id}.` });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Simulation action failed.' });
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-[760px] px-4 py-8 sm:px-6 space-y-6">
      <div className="space-y-1 border-b border-[var(--kb-border)] pb-4">
        <h1 className="text-[28px] font-bold tracking-tight text-[var(--kb-text)]">Admin controls</h1>
        <p className="text-[14px] text-[var(--kb-muted)]">Override the live simulator to test wickets, boundaries, innings transitions, and reconnect catch-up.</p>
      </div>
      {notice && <p role="status" className={`text-[14px] font-medium ${notice.kind === 'error' ? 'text-[var(--kb-wicket)]' : 'text-[var(--kb-primary)]'}`}>{notice.text}</p>}
      {user?.role === 'admin' ? (
        <div className="space-y-6">
          {match && <div className="rounded-xl bg-[var(--kb-surface)] p-5 space-y-1">
            <p className="text-[13px] text-[var(--kb-muted)]">Active match: <strong className="text-[var(--kb-text)]">{match.id}</strong> · Loop {match.currentLoop} · Innings {match.currentInnings}</p>
            <p className="font-score text-[28px] font-bold text-[var(--kb-text)]">{match.battingTeamCode} {match.score.runs}/{match.score.wickets} ({match.score.oversText})</p>
          </div>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button type="button" disabled={actionBusy || !match} onClick={() => void triggerAction('force_wicket', 'Forced wicket')} className="min-h-[48px] px-4 rounded-xl bg-[var(--kb-wicket)] text-[var(--kb-wicket-ink)] font-semibold text-[14px] flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50"><Zap className="h-4 w-4" />Force wicket</button>
            <button type="button" disabled={actionBusy || !match} onClick={() => void triggerAction('force_six', 'Forced six')} className="min-h-[48px] px-4 rounded-xl bg-[var(--kb-six)] text-[var(--kb-six-ink)] font-semibold text-[14px] flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50"><Zap className="h-4 w-4" />Force six</button>
            <button type="button" disabled={actionBusy || !match} onClick={() => void triggerAction('force_four', 'Forced four')} className="min-h-[48px] px-4 rounded-xl bg-[var(--kb-primary)] text-[var(--kb-primary-ink)] font-semibold text-[14px] flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50"><Zap className="h-4 w-4" />Force four</button>
            <button type="button" disabled={actionBusy || !match} onClick={() => void triggerAction('toggle_pause', match?.paused ? 'Resumed' : 'Paused')} className="min-h-[48px] px-4 rounded-xl border border-[var(--kb-border)] bg-[var(--kb-surface)] text-[var(--kb-text)] font-semibold text-[14px] flex items-center justify-center gap-2 hover:border-[var(--kb-primary)] disabled:opacity-50">{match?.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}{match?.paused ? 'Resume simulator' : 'Pause simulator'}</button>
            <button type="button" disabled={actionBusy || !match} onClick={() => void triggerAction('new_loop', 'New match loop')} className="sm:col-span-2 min-h-[48px] px-4 rounded-xl border border-[var(--kb-border)] bg-[var(--kb-bg)] text-[var(--kb-text)] font-semibold text-[14px] flex items-center justify-center gap-2 hover:border-[var(--kb-primary)] disabled:opacity-50"><RotateCcw className="h-4 w-4" />Start next match loop (seq keeps rising)</button>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--kb-surface)] p-5 space-y-3">
          <p className="text-[14px] text-[var(--kb-text)]">{user ? 'Your account has fan access. Only the environment configured admin can control the simulator.' : 'Sign in with the environment configured admin account to manage the live simulator.'}</p>
          {!user && <button type="button" onClick={onRequireAuth} className="min-h-[44px] px-4 rounded-lg bg-[var(--kb-primary)] text-[var(--kb-primary-ink)] font-semibold text-[14px]">Sign in</button>}
        </div>
      )}
    </main>
  );
}
