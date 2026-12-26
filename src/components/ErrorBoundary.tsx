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
        <div className="card max-w-md p-6 text-center">
          <p className="text-xl font-bold">{retrying ? 'One moment…' : 'Something went wrong'}</p>
          <p className="mt-1 text-base text-ink-2">
            {retrying ? 'RunPass is reloading this page by itself.' : 'Reloading didn’t fix it. Your details are safe – please try again.'}
          </p>
          {!retrying && (
            <div className="mt-5 flex justify-center gap-3">
              <button className="btn btn-brand" onClick={() => { sessionStorage.removeItem(KEY); window.location.reload(); }}>Try again</button>
              <a className="btn btn-outline" href="/">Start page</a>
            </div>
          )}
          <p className="mt-5 break-words font-mono text-xs text-ink-3">{error.message}</p>
        </div>
      </div>
    );
  }
}
