import { FormEvent, useMemo, useState } from 'react';
import { Mic, MicOff, Send } from 'lucide-react';
import { AskResult, PublicUser } from '../shared/types';
import { api, ApiError } from '../lib/api';

interface AskPanelProps {
  matchId: string;
  user: PublicUser | null;
  onRequireAuth: () => void;
}

const EXAMPLE_QUESTIONS = [
  'What is the score?',
  'Who is the top scorer?',
  'What is the current partnership?',
  'How was the last over?',
  'What is the required rate?',
];

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

export function AskPanel({ matchId, user, onRequireAuth }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [history, setHistory] = useState<
    Array<{ id: string; question: string; result: AskResult }>
  >([]);

  const speechSupported = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as {
      SpeechRecognition?: unknown;
      webkitSpeechRecognition?: unknown;
    };
    return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
  }, []);

  const submitQuestion = async (raw: string) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    const q = raw.trim();
    if (!q || loading) return;

    setLoading(true);
    setError(null);
    try {
      const result = await api.askMatch(matchId, q);
      setHistory((prev) => [
        { id: `${Date.now()}`, question: q, result },
        ...prev.slice(0, 9),
      ]);
      setQuestion('');
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not check the scorebook. Please retry.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const handleVoice = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    rec.onresult = (ev) => {
      const spoken = ev.results[0]?.[0]?.transcript ?? '';
      if (spoken) {
        setQuestion(spoken);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={handleSubmit} className="space-y-2">
        <label htmlFor="kb-ask-input" className="text-[13px] text-[var(--kb-muted)] block">
          Answers are computed directly from the scorebook.
        </label>
        <div className="flex items-center gap-2">
          <input
            id="kb-ask-input"
            type="text"
            value={question}
            maxLength={240}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={
              user ? 'Ask about score, bowlers, partnership...' : 'Sign in to ask the match'
            }
            className="flex-1 min-h-[44px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 text-[14px] text-[var(--kb-text)] placeholder:text-[var(--kb-muted)]"
          />
          {speechSupported && (
            <button
              type="button"
              onClick={handleVoice}
              aria-label={listening ? 'Listening' : 'Ask with voice'}
              className={`min-h-[44px] min-w-[44px] rounded-lg border border-[var(--kb-border)] flex items-center justify-center transition-colors ${
                listening
                  ? 'bg-[var(--kb-wicket)] text-[var(--kb-wicket-ink)] border-transparent'
                  : 'bg-[var(--kb-surface)] text-[var(--kb-text)] hover:border-[var(--kb-primary)]'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </button>
          )}
          <button
            type="submit"
            disabled={loading || (Boolean(user) && question.trim().length < 2)}
            aria-label="Ask question"
            className="min-h-[44px] min-w-[44px] rounded-lg bg-[var(--kb-primary)] text-[var(--kb-primary-ink)] flex items-center justify-center hover:opacity-90 disabled:opacity-45"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </form>

      {/* Example questions */}
      <div className="flex flex-wrap gap-1.5">
        {EXAMPLE_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => void submitQuestion(q)}
            className="min-h-[36px] px-2.5 rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] text-[12px] text-[var(--kb-text)] hover:border-[var(--kb-primary)] transition-colors"
          >
            {q}
          </button>
        ))}
      </div>

      {loading && (
        <p role="status" className="text-[13px] text-[var(--kb-muted)]">
          Checking the scorebook...
        </p>
      )}

      {error && (
        <div className="flex items-center justify-between gap-2 text-[13px] text-[var(--kb-wicket)]">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void submitQuestion(question)}
            className="underline font-semibold whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* Results */}
      <div className="divide-y divide-[var(--kb-border)]">
        {history.map((item) => (
          <div key={item.id} className="py-3 space-y-1">
            <p className="text-[12px] font-semibold text-[var(--kb-muted)]">
              {item.question}
            </p>
            <p className="text-[14px] leading-relaxed text-[var(--kb-text)]">
              {item.result.answer}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
