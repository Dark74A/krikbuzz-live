import { useState } from 'react';
import {
  LeaderboardPayload,
  MatchMeta,
  PREDICTION_BUCKETS,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
} from '../shared/types';
import { api, ApiError } from '../lib/api';

interface PredictPanelProps {
  match: MatchMeta;
  user: PublicUser | null;
  myPredictions: PredictionRecord[];
  leaderboard: LeaderboardPayload;
  latestNotice: {
    over: number;
    actualRuns: number;
    points: number;
    bucket: string;
  } | null;
  onPredictionSaved: (pred: PredictionRecord) => void;
  onRequireAuth: () => void;
}

export function PredictPanel({
  match,
  user,
  myPredictions,
  leaderboard,
  latestNotice,
  onPredictionSaved,
  onRequireAuth,
}: PredictPanelProps) {
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: 'error' | 'success';
    text: string;
  } | null>(null);

  const target = match.nextPredictOver;
  const existingForTarget = target
    ? myPredictions.find(
        (p) =>
          p.loop === target.loop &&
          p.innings === target.innings &&
          p.over === target.over
      )
    : undefined;

  const legalCompletedInCurrentOver = match.score.legalBalls % 6;
  const ballsLeftHint = Math.max(0, 6 - legalCompletedInCurrentOver);

  const handleSelectBucket = async (bucket: PredictionBucket) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!target || existingForTarget || submitting) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(match.id, {
        loop: target.loop,
        innings: target.innings,
        over: target.over,
        bucket,
      });
      onPredictionSaved(res.prediction);
      setFeedback({
        kind: 'success',
        text: `Saved ${bucket} for over ${target.over}.`,
      });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : 'Could not save prediction. Try again.';
      setFeedback({ kind: 'error', text: msg });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Prediction box */}
      <div className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-bold text-[var(--kb-text)]">
            {target ? `Predict over ${target.over}` : 'Next over prediction'}
          </h3>
          {target && (
            <span className="text-[12px] text-[var(--kb-muted)] tabular-nums">
              Locks in ~{ballsLeftHint} ball{ballsLeftHint === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <p className="text-[13px] text-[var(--kb-muted)]">
          Exact range earns 10 points. Either neighbouring range earns 3 points. Extras count.
        </p>

        {latestNotice && (
          <div className="rounded-lg bg-[var(--kb-six-bg)] px-3 py-2 text-[13px] font-medium text-[var(--kb-text)]">
            Over {latestNotice.over} finished on {latestNotice.actualRuns} runs (your pick {latestNotice.bucket}):{' '}
            <strong className="font-score">+{latestNotice.points} pts</strong>
          </div>
        )}

        {!target ? (
          <p className="text-[14px] text-[var(--kb-muted)]">
            Waiting for the next over to open.
          </p>
        ) : existingForTarget ? (
          <div className="rounded-xl bg-[var(--kb-surface)] px-3.5 py-3 flex items-center justify-between gap-2 text-[14px]">
            <div>
              <span className="text-[var(--kb-muted)]">Saved for {target.label}: </span>
              <strong className="font-score text-[var(--kb-text)]">
                {existingForTarget.bucket} runs
              </strong>
            </div>
            <span className="text-[12px] font-semibold text-[var(--kb-primary)]">
              Locked in
            </span>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1 sm:gap-1.5" role="group" aria-label={`Pick a run range for over ${target.over}`}>
            {PREDICTION_BUCKETS.map((b) => (
              <button
                key={b.id}
                type="button"
                disabled={submitting}
                onClick={() => void handleSelectBucket(b.id)}
                className="min-h-[44px] px-0.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] hover:border-[var(--kb-primary)] hover:text-[var(--kb-primary)] text-[12px] sm:text-[14px] font-score font-bold text-[var(--kb-text)] transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {b.label}
              </button>
            ))}
          </div>
        )}

        {!user && (
          <button
            type="button"
            onClick={onRequireAuth}
            className="text-[13px] font-semibold text-[var(--kb-primary)] hover:underline"
          >
            Sign in to save your prediction
          </button>
        )}

        {feedback && (
          <p
            role="status"
            className={`text-[13px] font-medium ${
              feedback.kind === 'error'
                ? 'text-[var(--kb-wicket)]'
                : 'text-[var(--kb-primary)]'
            }`}
          >
            {feedback.text}
          </p>
        )}

        {/* Recent personal predictions */}
        {myPredictions.length > 0 && (
          <div className="pt-2 border-t border-[var(--kb-border)] space-y-1.5">
            <h4 className="text-[12px] font-semibold text-[var(--kb-muted)]">
              Your recent picks
            </h4>
            <div className="divide-y divide-[var(--kb-border)] text-[13px]">
              {myPredictions.slice(0, 4).map((p) => (
                <div
                  key={p.id}
                  className="py-1.5 flex items-center justify-between gap-2"
                >
                  <span className="text-[var(--kb-text)] tabular-nums">
                    Inn {p.innings}, Ov {p.over} · <strong>{p.bucket}</strong>
                  </span>
                  <span className="font-score text-[var(--kb-muted)]">
                    {p.status === 'pending'
                      ? 'Pending'
                      : p.status === 'void'
                        ? 'Void'
                        : `${p.actualRuns} runs · +${p.points}`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Leaderboard */}
      <div className="pt-4 border-t border-[var(--kb-border)] space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-[15px] font-bold text-[var(--kb-text)]">
            Leaderboard
          </h3>
          {leaderboard.yourRank && (
            <span className="text-[12px] font-semibold text-[var(--kb-primary)] tabular-nums">
              You are #{leaderboard.yourRank.rank} ({leaderboard.yourRank.points} pts)
            </span>
          )}
        </div>

        {leaderboard.entries.length === 0 ? (
          <p className="text-[13px] text-[var(--kb-muted)] py-3">
            No points yet. Make a prediction for the next over to get on the board.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead>
                <tr className="border-b border-[var(--kb-border)] text-[12px] text-[var(--kb-muted)]">
                  <th className="py-1.5 pr-2 font-medium">#</th>
                  <th className="py-1.5 pr-2 font-medium">Fan</th>
                  <th className="py-1.5 px-2 text-right font-medium">Exact</th>
                  <th className="py-1.5 pl-2 text-right font-medium">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--kb-border)]">
                {leaderboard.entries.slice(0, 50).map((entry) => {
                  const isYou = user?.id === entry.userId;
                  return (
                    <tr
                      key={entry.userId}
                      className={isYou ? 'bg-[var(--kb-four-bg)] font-semibold' : ''}
                    >
                      <td className="py-2 pr-2 tabular-nums text-[var(--kb-muted)]">
                        {entry.rank}
                      </td>
                      <td className="py-2 pr-2 text-[var(--kb-text)] truncate max-w-[140px]">
                        {entry.userName}
                        {isYou ? ' (you)' : ''}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums text-[var(--kb-muted)]">
                        {entry.exactHits}
                      </td>
                      <td className="py-2 pl-2 text-right font-score font-bold text-[var(--kb-text)]">
                        {entry.points}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
