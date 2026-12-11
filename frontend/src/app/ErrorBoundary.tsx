import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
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

  private reset = () => {
    this.setState((s) => ({ failed: false, resetKey: s.resetKey + 1 }))
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="card" role="alert">
          <p className="text">화면을 표시하지 못했습니다.</p>
          <button type="button" className="btn" onClick={this.reset}>
            다시 불러오기
          </button>
        </div>
      )
    }
    return <div key={this.state.resetKey}>{this.props.children}</div>
  }
}
