import { useAuth } from '../context/useAuth';
import { VISUAL_ASSETS } from '../data/previewCatalog';
import { AlertBanner } from './AlertBanner';

export function AuthSplitShell({
  eyebrow,
  title,
  subtitle,
  visualHeading = 'Stone-Baked Craft. Modern Security.',
  visualCopy = 'Verified accounts, memory-only tokens, and protected sessions built for fast reordering.',
  visualImage = VISUAL_ASSETS.brandOven,
  headingId,
  children,
}) {
  const { authServiceDisabled } = useAuth();

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-auth-split">
        <aside className="pr-auth-visual" aria-label="PIZZA RUSH atmosphere">
          <img src={visualImage} alt="PIZZA RUSH wood-fired artisan pizza" />
          <div className="pr-auth-visual-content">
            <span className="pr-eyebrow">PIZZA RUSH &bull; Hot. Fast. Delivered.</span>
            <h2 style={{ fontSize: '28px', marginBottom: '10px' }}>{visualHeading}</h2>
            <p className="pr-muted" style={{ fontSize: '14px', maxWidth: '380px' }}>
              {visualCopy}
            </p>
          </div>
        </aside>

        <section className="pr-glass-card" aria-labelledby={headingId}>
          <div className="pr-card-header">
            <span className="pr-eyebrow">{eyebrow}</span>
            <h1 id={headingId} className="pr-card-title">
              {title}
            </h1>
            <p className="pr-card-subtitle">{subtitle}</p>
          </div>

          {authServiceDisabled && (
            <AlertBanner variant="warning" title="Authentication Service Paused">
              Authentication endpoints are currently disabled by the server configuration (
              <code>AUTH_ENABLED=false</code>). Submissions will activate once enabled by the
              administrator.
            </AlertBanner>
          )}

          {children}
        </section>
      </div>
    </div>
  );
}
