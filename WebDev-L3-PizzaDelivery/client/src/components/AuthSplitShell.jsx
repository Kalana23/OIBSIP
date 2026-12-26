import { useAuth } from '../context/useAuth';
import { VISUAL_ASSETS } from '../data/previewCatalog';
import { AlertBanner } from './AlertBanner';

export function AuthSplitShell({
  eyebrow,
  title,
  subtitle,
  visualHeading = 'Hot From the Oven.',
  visualCopy = 'Sign in with your verified PIZZA RUSH account to manage your profile and active sessions.',
  visualImage = VISUAL_ASSETS.cheesePullSlice,
  headingId,
  suppressDisabledBanner = false,
  children,
}) {
  const { authServiceDisabled } = useAuth();

  return (
    <div className="pr-container pr-section--compact">
      <div className="pr-auth-split">
        <aside className="pr-auth-visual" aria-label="PIZZA RUSH culinary showcase">
          <img src={visualImage} alt="PIZZA RUSH freshly baked pizza" />
          <div className="pr-auth-visual-content">
            <span className="pr-eyebrow">PIZZA RUSH &bull; Hot. Fast. Delivered.</span>
            <h2 style={{ fontSize: '28px', marginBottom: '10px' }}>{visualHeading}</h2>
            <p className="pr-muted" style={{ fontSize: '14px', maxWidth: '360px' }}>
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

          {authServiceDisabled && !suppressDisabledBanner && (
            <AlertBanner variant="warning" title="Sign-In Temporarily Unavailable">
              Account sign-in is currently paused in this server environment. Please try again once
              enabled.
            </AlertBanner>
          )}

          {children}
        </section>
      </div>
    </div>
  );
}
