import { Component } from 'react';
import { Link } from 'react-router-dom';

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Keep UI resilient without exposing internal traces.
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="pr-container pr-section">
          <div className="pr-glass-card pr-empty-state" role="alert">
            <span className="pr-eyebrow">Application Recovery</span>
            <h1>Something went wrong</h1>
            <p className="pr-muted">
              An unexpected interface error occurred. Return to the PIZZA RUSH homepage to continue.
            </p>
            <div className="pr-inline-actions">
              <Link
                to="/"
                className="pr-btn pr-btn--primary"
                onClick={() => this.setState({ hasError: false })}
              >
                Return Home
              </Link>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
