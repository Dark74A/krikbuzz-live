import { FormEvent, useState } from 'react';
import { X } from 'lucide-react';
import { PublicUser } from '../shared/types';
import { api, ApiError } from '../lib/api';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (token: string, user: PublicUser) => void;
}

export function AuthModal({ open, onClose, onSuccess }: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res =
        mode === 'signup'
          ? await api.signup(email, password, name)
          : await api.login(email, password);
      onSuccess(res.token, res.user);
      setName('');
      setEmail('');
      setPassword('');
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to authenticate.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="kb-auth-title"
    >
      <div className="w-full max-w-sm rounded-2xl bg-[var(--kb-bg)] border border-[var(--kb-border)] p-6 shadow-xl">
        <div className="flex items-center justify-between mb-4">
          <h2 id="kb-auth-title" className="text-[20px] font-bold text-[var(--kb-text)]">
            {mode === 'signup' ? 'Join Krikbuzz Live' : 'Sign in'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-[var(--kb-muted)] hover:text-[var(--kb-text)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="text-[13px] text-[var(--kb-muted)] mb-5">
          Sign in to make over predictions, join fan chat, and ask the scorebook. Guests can watch live without an account.
        </p>

        <div className="grid grid-cols-2 gap-1 p-1 bg-[var(--kb-surface)] rounded-lg mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
            className={`min-h-[38px] text-[13px] font-semibold rounded-md transition-colors ${
              mode === 'signup'
                ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                : 'text-[var(--kb-muted)]'
            }`}
          >
            Create account
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`min-h-[38px] text-[13px] font-semibold rounded-md transition-colors ${
              mode === 'login'
                ? 'bg-[var(--kb-bg)] text-[var(--kb-text)] shadow-sm'
                : 'text-[var(--kb-muted)]'
            }`}
          >
            Log in
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          {mode === 'signup' && (
            <div>
              <label htmlFor="kb-auth-name" className="block text-[13px] font-medium text-[var(--kb-text)] mb-1">
                Display name
              </label>
              <input
                id="kb-auth-name"
                type="text"
                required
                minLength={2}
                maxLength={40}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rohan S."
                className="w-full min-h-[44px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 text-[14px] text-[var(--kb-text)]"
              />
            </div>
          )}

          <div>
            <label htmlFor="kb-auth-email" className="block text-[13px] font-medium text-[var(--kb-text)] mb-1">
              Email
            </label>
            <input
              id="kb-auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="w-full min-h-[44px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 text-[14px] text-[var(--kb-text)]"
            />
          </div>

          <div>
            <label htmlFor="kb-auth-password" className="block text-[13px] font-medium text-[var(--kb-text)] mb-1">
              Password
            </label>
            <input
              id="kb-auth-password"
              type="password"
              required
              minLength={mode === 'signup' ? 6 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
              className="w-full min-h-[44px] rounded-lg border border-[var(--kb-border)] bg-[var(--kb-surface)] px-3 text-[14px] text-[var(--kb-text)]"
            />
          </div>

          {error && (
            <p role="alert" className="text-[13px] font-medium text-[var(--kb-wicket)]">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-[44px] rounded-lg bg-[var(--kb-primary)] text-[var(--kb-primary-ink)] font-semibold text-[14px] hover:opacity-90 disabled:opacity-50"
          >
            {submitting
              ? 'Please wait...'
              : mode === 'signup'
                ? 'Create fan account'
                : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
}
