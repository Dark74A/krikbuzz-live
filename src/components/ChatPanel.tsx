import { FormEvent, useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { ChatMessageRecord, PublicUser } from '../shared/types';
import { api, ApiError } from '../lib/api';

interface ChatPanelProps {
  matchId: string;
  user: PublicUser | null;
  messages: ChatMessageRecord[];
  onMessageSent: (msg: ChatMessageRecord) => void;
  onRequireAuth: () => void;
}

export function ChatPanel({
  matchId,
  user,
  messages,
  onMessageSent,
  onRequireAuth,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [messages.length]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    const trimmed = draft.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setError(null);
    try {
      const res = await api.postChat(matchId, trimmed);
      onMessageSent(res.message);
      setDraft('');
    } catch (err) {
      // Keep draft intact on 422/429 errors so user can edit or wait
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not send message. Try again.'
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-[340px]">
      <div className="flex-1 overflow-y-auto kb-scroll space-y-3 pr-1 max-h-[420px]">
        {messages.length === 0 ? (
          <p className="py-10 text-center text-[14px] text-[var(--kb-muted)]">
            Start the conversation.
          </p>
        ) : (
          messages.map((m) => {
            const isMine = user?.id === m.userId;
            return (
              <div
                key={m.id}
                className="animate-message-settle py-2 border-b border-[var(--kb-border)] last:border-b-0"
              >
                <div className="flex items-baseline justify-between gap-2 text-[12px]">
                  <span
                    className={`font-semibold ${
                      isMine
                        ? 'text-[var(--kb-primary)]'
                        : 'text-[var(--kb-text)]'
                    }`}
                  >
                    {m.userName}
                  </span>
                  <span className="text-[var(--kb-muted)] tabular-nums">
                    {new Date(m.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p className="text-[14px] leading-snug text-[var(--kb-text)] mt-0.5 break-words">
                  {m.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="pt-3 mt-2 border-t border-[var(--kb-border)] space-y-2"
      >
        {error && (
          <p role="alert" className="text-[12px] font-medium text-[var(--kb-wicket)]">
            {error}
          </p>
        )}

        <div className="flex items-center gap-2">
          <label htmlFor="kb-chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="kb-chat-input"
            type="text"
            value={draft}
            maxLength={280}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              user ? 'React to the match...' : 'Sign in to join fan chat'
            }
            className="flex-1 min-h-[44px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 text-[14px] text-[var(--kb-text)] placeholder:text-[var(--kb-muted)] focus:outline-2 focus:outline-[var(--kb-primary)]"
          />
          <button
            type="submit"
            disabled={sending || (Boolean(user) && draft.trim().length === 0)}
            aria-label={user ? 'Send message' : 'Sign in to chat'}
            className="min-h-[44px] min-w-[44px] rounded-lg bg-[var(--kb-primary)] text-[var(--kb-primary-ink)] flex items-center justify-center hover:opacity-90 disabled:opacity-45 transition-opacity"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
        <div className="flex items-center justify-between text-[11px] text-[var(--kb-muted)]">
          <span>Moderated · 5 msgs / 10s</span>
          <span className="tabular-nums">{draft.length}/280</span>
        </div>
      </form>
    </div>
  );
}
