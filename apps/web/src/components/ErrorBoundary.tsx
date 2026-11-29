import { Component, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

interface State { error: Error | null }

class BoundaryInner extends Component<{ children: ReactNode; resetKey: string }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[app] render error:', error);
  }

  componentDidUpdate(prev: { resetKey: string }) {
    // Navigating to a different screen resets the crashed subtree automatically
    // so the user can simply move on; "Try again" resets in place.
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-[60vh] items-center justify-center p-6">
          <div className="max-w-md text-center">
            <div className="text-3xl"></div>
            <h1 className="mt-3 text-xl font-semibold">This screen hit an unexpected error</h1>
            <p className="mt-2 text-sm text-muted" style={{ wordBreak: 'break-word' }}>
              {this.state.error.message}
            </p>
            <p className="mt-1 text-xs text-muted">
              Your data is safe — this is a display error on this screen only.
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                className="btn-primary"
                onClick={() => this.setState({ error: null })}
              >
                Try again
              </button>
              <Link className="text-sm underline" to="/app">Go to Overview</Link>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Route-level error boundary: keeps a crash on one page from blanking the
 *  whole app (no shell, no navigation). Reset key is the pathname, so moving
 *  to another screen drops the error state instead of keeping the crater. */
export default function ErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <BoundaryInner resetKey={pathname}>{children}</BoundaryInner>;
}
