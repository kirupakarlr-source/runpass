import { Component, type ErrorInfo, type ReactNode } from 'react';

const KEY = 'runpass-recover';

/**
 * Self-healing screen: if a page crashes while drawing, RunPass reloads it by itself (once, quickly).
 * If it keeps crashing, it stops reloading and shows a clear message with a button instead.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; retrying: boolean }> {
  state = { error: null as Error | null, retrying: false };

  static getDerivedStateFromError(error: Error) {
    return { error, retrying: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[RunPass] page error – recovering', error, info.componentStack);
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last > 30_000) {
      // first crash in 30 s: reload straight away (usually a one-off, e.g. data changed mid-draw)
      sessionStorage.setItem(KEY, String(Date.now()));
      this.setState({ retrying: true });
      setTimeout(() => window.location.reload(), 800);
    }
  }

  render() {
    const { error, retrying } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="grid min-h-dvh place-items-center p-6" data-testid="recovering">
        <div className="glass max-w-md p-6 text-center">
          <p className="text-lg font-semibold text-slate-900">{retrying ? 'Fixing a hiccup…' : 'Something went wrong'}</p>
          <p className="mt-1 text-sm text-slate-500">
            {retrying ? 'RunPass is reloading this page by itself.' : 'Reloading didn’t fix it. Your data is safe – try again, or go back to Admin.'}
          </p>
          {!retrying && (
            <div className="mt-4 flex justify-center gap-2">
              <button className="btn btn-brand" onClick={() => { sessionStorage.removeItem(KEY); window.location.reload(); }}>Try again</button>
              <a className="btn btn-glass" href="/admin">Admin</a>
            </div>
          )}
          <p className="mt-4 break-words font-mono text-[11px] text-slate-400">{error.message}</p>
        </div>
      </div>
    );
  }
}
