import { useState } from 'react';
import { evaluatePasswordPolicy } from '../utils/authSecurity';

export function PasswordInput({
  id,
  name,
  label,
  value,
  onChange,
  autoComplete = 'current-password',
  placeholder = '',
  error = '',
  hint = '',
  showPolicy = false,
  disabled = false,
  required = true,
}) {
  const [visible, setVisible] = useState(false);
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const policyId = `${id}-policy`;

  const describedBy = [
    error ? errorId : null,
    hint ? hintId : null,
    showPolicy ? policyId : null,
  ]
    .filter(Boolean)
    .join(' ');

  const { checks } = showPolicy ? evaluatePasswordPolicy(value) : { checks: null };

  return (
    <div className="pr-field">
      <label className="pr-label" htmlFor={id}>
        {label}
      </label>
      <div className="pr-password-wrap">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          className="pr-input"
          value={value}
          onChange={onChange}
          autoComplete={autoComplete}
          placeholder={placeholder}
          disabled={disabled}
          required={required}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy || undefined}
        />
        <button
          type="button"
          className="pr-password-toggle"
          onClick={() => setVisible((prev) => !prev)}
          aria-pressed={visible}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          disabled={disabled}
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>

      {hint && (
        <p id={hintId} className="pr-field-hint">
          {hint}
        </p>
      )}

      {error && (
        <p id={errorId} className="pr-field-error" role="alert">
          {error}
        </p>
      )}

      {showPolicy && checks && (
        <ul id={policyId} className="pr-policy-list" aria-label="Password requirements">
          <li className={`pr-policy-item ${checks.minLength ? 'pr-policy-item--met' : ''}`}>
            <span aria-hidden="true">{checks.minLength ? '✓' : '○'}</span> 8–128 characters
          </li>
          <li className={`pr-policy-item ${checks.hasUpper ? 'pr-policy-item--met' : ''}`}>
            <span aria-hidden="true">{checks.hasUpper ? '✓' : '○'}</span> Uppercase letter
          </li>
          <li className={`pr-policy-item ${checks.hasLower ? 'pr-policy-item--met' : ''}`}>
            <span aria-hidden="true">{checks.hasLower ? '✓' : '○'}</span> Lowercase letter
          </li>
          <li className={`pr-policy-item ${checks.hasDigit ? 'pr-policy-item--met' : ''}`}>
            <span aria-hidden="true">{checks.hasDigit ? '✓' : '○'}</span> Number (0–9)
          </li>
          <li className={`pr-policy-item ${checks.hasSpecial ? 'pr-policy-item--met' : ''}`}>
            <span aria-hidden="true">{checks.hasSpecial ? '✓' : '○'}</span> Special character
          </li>
        </ul>
      )}
    </div>
  );
}
