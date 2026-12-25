export function AlertBanner({ variant = 'info', title = '', children, className = '' }) {
  if (!children && !title) {
    return null;
  }

  const isAssertive = variant === 'error' || variant === 'warning';

  return (
    <div
      className={`pr-alert pr-alert--${variant} ${className}`.trim()}
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
    >
      {title && <p className="pr-alert-title">{title}</p>}
      {children && <div className="pr-alert-body">{children}</div>}
    </div>
  );
}
