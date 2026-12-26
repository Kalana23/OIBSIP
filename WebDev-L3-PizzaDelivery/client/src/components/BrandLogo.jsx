export function BrandLogo({ size = 40, showWordmark = true, className = '' }) {
  return (
    <span className={`pr-brand ${className}`.trim()}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="pr-brand-emblem"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="prFlameBg" x1="6" y1="6" x2="42" y2="42" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#1A1210" />
            <stop offset="100%" stopColor="#080808" />
          </linearGradient>
          <linearGradient id="prFlameStroke" x1="8" y1="40" x2="40" y2="8" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#D71920" />
            <stop offset="55%" stopColor="#FF6500" />
            <stop offset="100%" stopColor="#FFB547" />
          </linearGradient>
          <linearGradient id="prSliceGrad" x1="15" y1="14" x2="36" y2="35" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFB547" />
            <stop offset="52%" stopColor="#FF6500" />
            <stop offset="100%" stopColor="#D71920" />
          </linearGradient>
        </defs>

        {/* Sculpted dark medallion with warm ember rim */}
        <rect
          x="2"
          y="2"
          width="44"
          height="44"
          rx="13"
          fill="url(#prFlameBg)"
          stroke="url(#prFlameStroke)"
          strokeWidth="1.75"
        />

        {/* Forward rush motion streaks */}
        <path
          d="M7.5 18.5H15.5"
          stroke="#FF6500"
          strokeWidth="2.1"
          strokeLinecap="round"
          opacity="0.85"
        />
        <path
          d="M6.5 24.5H13.5"
          stroke="#FFB547"
          strokeWidth="1.9"
          strokeLinecap="round"
          opacity="0.7"
        />
        <path
          d="M9.5 30.5H15"
          stroke="#D71920"
          strokeWidth="1.8"
          strokeLinecap="round"
          opacity="0.85"
        />

        {/* Stylized flame silhouette wrapping the pizza slice */}
        <path
          d="M27.8 9.2C32.4 13.8 38.2 19.6 38.2 27.1C38.2 33.4 33.1 38.5 26.8 38.5C21.2 38.5 17 34.4 17 29.1C17 25.4 19 22.4 21.4 19.8C21.1 22 22.1 23.6 23.4 24.1C22.4 19.3 24.6 13.4 27.8 9.2Z"
          fill="#D71920"
          opacity="0.28"
        />

        {/* Crisp geometric pizza slice angled dynamically forward */}
        <path
          d="M15.6 14.8C22.4 12.1 30.4 13.6 35.8 18.4L23.2 36.2L15.6 14.8Z"
          fill="url(#prSliceGrad)"
        />

        {/* Golden artisan crust arc */}
        <path
          d="M14.7 13.8C22.2 10.7 31.1 12.3 37 17.6"
          stroke="#FFF5E6"
          strokeWidth="3.2"
          strokeLinecap="round"
        />

        {/* Cupped pepperoni accents on the slice */}
        <circle cx="22.8" cy="20.4" r="2.2" fill="#8C0D12" stroke="#FFF5E6" strokeWidth="0.6" />
        <circle cx="28.3" cy="21.5" r="2.0" fill="#8C0D12" stroke="#FFF5E6" strokeWidth="0.6" />
        <circle cx="24.2" cy="27.2" r="1.85" fill="#8C0D12" stroke="#FFF5E6" strokeWidth="0.6" />
      </svg>

      {showWordmark && (
        <span className="pr-brand-text">
          <span className="pr-brand-name">PIZZA RUSH</span>
          <span className="pr-brand-tagline">Hot. Fast. Delivered.</span>
        </span>
      )}
    </span>
  );
}
