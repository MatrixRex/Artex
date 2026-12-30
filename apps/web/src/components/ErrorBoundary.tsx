import { Component, type ReactNode } from 'react'

/** A crash shows what went wrong and a Reload button instead of a blank window. Nothing is lost: the work is on the server. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="grid h-screen place-items-center bg-canvas p-8 text-fg">
        <div className="flex max-w-xl flex-col gap-3">
          <h1 className="text-title2 font-semibold">Something broke in the interface</h1>
          <p className="text-body text-fg-muted">Your work is saved. Reload to carry on.</p>
          <pre className="max-h-60 overflow-auto rounded-pop bg-raised p-3 text-callout text-danger">{error.message}</pre>
          <button className="btn-primary self-start" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }
}
