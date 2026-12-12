import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  /** When this value changes (for example the route), a shown error is cleared. */
  resetKey?: string
}
interface State {
  failed: boolean
  resetKey: number
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, resetKey: 0 }

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('UI error caught by ErrorBoundary', error, info.componentStack)
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.reset()
  }

  private reset = () => {
    this.setState((s) => ({ failed: false, resetKey: s.resetKey + 1 }))
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="card" role="alert">
          <p className="text">화면을 표시하지 못했습니다.</p>
          <div className="actions">
            <button type="button" className="btn" onClick={this.reset}>
              다시 불러오기
            </button>
            <a className="btn btn-quiet" href="/">
              홈으로 이동
            </a>
          </div>
        </div>
      )
    }
    return <div key={this.state.resetKey}>{this.props.children}</div>
  }
}
