import { useState, type FormEvent } from 'react';
import { ConsoleApiError } from '@/lib/api-client';
import { LockIcon } from './icons';

export function UnlockScreen({
  onUnlock,
  notice,
}: {
  onUnlock: (token: string) => Promise<void>;
  notice?: string | null;
}): JSX.Element {
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(notice ?? null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setError('Enter the operator console token.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onUnlock(trimmed);
      setToken('');
    } catch (err) {
      if (err instanceof ConsoleApiError) {
        setError(err.message);
      } else {
        setError('Failed to verify token.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-(--c-bg) px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="flex size-11 items-center justify-center rounded-xl border border-(--c-border-strong) bg-(--c-surface) text-(--c-accent) shadow-xs">
            <LockIcon className="size-5" />
          </div>
          <h1 className="mt-4 text-lg font-semibold tracking-[-0.02em] text-(--c-text)">
            Silverhand Console
          </h1>
          <p className="mt-1 text-xs text-(--c-text-muted)">
            Operator analytics &amp; system diagnostics
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-(--c-border) bg-(--c-surface) p-6 shadow-xs"
        >
          <label className="block">
            <span className="text-xs font-medium text-(--c-text-secondary)">Console Token</span>
            <div className="relative mt-1.5">
              <input
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                autoFocus
                placeholder="SILVERHAND_CONSOLE_TOKEN"
                className="font-mono-code w-full rounded-lg border border-(--c-border-strong) bg-(--c-bg) py-2 pr-14 pl-3 text-xs text-(--c-text) placeholder:text-(--c-text-muted) focus:border-(--c-accent) focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowToken((prev) => !prev)}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded px-2 py-0.5 text-[11px] font-medium text-(--c-text-muted) hover:bg-(--c-hover) hover:text-(--c-text)"
              >
                {showToken ? 'Hide' : 'Show'}
              </button>
            </div>
          </label>

          {error ? (
            <p
              role="alert"
              className="mt-3 rounded-lg bg-(--c-danger-soft) px-3 py-2 text-xs text-(--c-danger)"
            >
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="mt-4 flex w-full items-center justify-center rounded-lg bg-(--c-accent) px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-(--c-accent-hover) disabled:opacity-50"
          >
            {submitting ? 'Verifying...' : 'Unlock Console'}
          </button>

          <p className="mt-4 text-center text-[11px] leading-relaxed text-(--c-text-muted)">
            Token is kept in browser memory only and never persisted to Web Storage or cookies.
          </p>
        </form>
      </div>
    </div>
  );
}
