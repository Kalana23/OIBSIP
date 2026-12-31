/**
 * PIZZA RUSH — CINEMATIC INFERNO EDITION
 * Ultra-detailed multi-layered culinary Pizza Visualizer.
 * Supports smooth overhead Assembled View and 3D isometric Exploded-Layer View,
 * interactive size scaling, organic crust char/blisters, textured sauces,
 * golden blistered melted cheese pools, and detailed realistic topping sprites.
 */

const TOPPING_PLACEMENTS = Object.freeze({
  pepperoni: [
    { x: 152, y: 122, r: -14, s: 1.05 },
    { x: 246, y: 118, r: 22, s: 1.0 },
    { x: 116, y: 196, r: 10, s: 0.96 },
    { x: 202, y: 186, r: -8, s: 1.08 },
    { x: 282, y: 192, r: 34, s: 0.98 },
    { x: 146, y: 264, r: 18, s: 1.02 },
    { x: 236, y: 270, r: -26, s: 1.04 },
    { x: 196, y: 126, r: 40, s: 0.92 },
  ],
  chicken: [
    { x: 142, y: 150, r: -24, s: 1.0 },
    { x: 242, y: 148, r: 36, s: 1.05 },
    { x: 192, y: 214, r: 12, s: 1.08 },
    { x: 128, y: 236, r: -40, s: 0.96 },
    { x: 266, y: 232, r: 22, s: 1.02 },
    { x: 194, y: 282, r: -12, s: 0.95 },
  ],
  'peri-chicken': [
    { x: 164, y: 132, r: 18, s: 1.04 },
    { x: 254, y: 162, r: -30, s: 1.0 },
    { x: 132, y: 204, r: 42, s: 0.98 },
    { x: 216, y: 206, r: -16, s: 1.06 },
    { x: 174, y: 266, r: 28, s: 1.0 },
    { x: 246, y: 256, r: -44, s: 0.95 },
  ],
  mushroom: [
    { x: 174, y: 114, r: -18, s: 0.95 },
    { x: 266, y: 146, r: 44, s: 1.0 },
    { x: 126, y: 176, r: -52, s: 0.95 },
    { x: 216, y: 170, r: 18, s: 1.02 },
    { x: 274, y: 224, r: 78, s: 0.96 },
    { x: 154, y: 244, r: -120, s: 1.0 },
    { x: 226, y: 282, r: 140, s: 0.92 },
  ],
  olive: [
    { x: 134, y: 138, r: 0, s: 0.95 },
    { x: 224, y: 112, r: 0, s: 0.9 },
    { x: 276, y: 176, r: 0, s: 1.0 },
    { x: 184, y: 198, r: 0, s: 0.94 },
    { x: 120, y: 226, r: 0, s: 0.96 },
    { x: 248, y: 242, r: 0, s: 1.0 },
    { x: 188, y: 278, r: 0, s: 0.92 },
  ],
  pepper: [
    { x: 156, y: 162, r: -28, s: 1.0 },
    { x: 240, y: 136, r: 42, s: 0.96 },
    { x: 264, y: 204, r: 108, s: 1.02 },
    { x: 136, y: 252, r: -70, s: 0.98 },
    { x: 210, y: 258, r: 15, s: 1.0 },
  ],
  onion: [
    { x: 172, y: 142, r: 24, s: 1.0 },
    { x: 252, y: 184, r: -48, s: 1.04 },
    { x: 144, y: 218, r: 72, s: 0.96 },
    { x: 218, y: 244, r: -18, s: 1.02 },
    { x: 188, y: 112, r: 135, s: 0.92 },
  ],
  tomato: [
    { x: 124, y: 162, r: -20, s: 0.95 },
    { x: 228, y: 134, r: 30, s: 1.0 },
    { x: 172, y: 218, r: -10, s: 1.02 },
    { x: 268, y: 214, r: 52, s: 0.95 },
    { x: 164, y: 276, r: 15, s: 0.98 },
    { x: 234, y: 268, r: -35, s: 0.96 },
  ],
  jalapeno: [
    { x: 186, y: 150, r: 16, s: 0.95 },
    { x: 248, y: 198, r: -42, s: 1.0 },
    { x: 150, y: 196, r: 64, s: 0.96 },
    { x: 204, y: 246, r: -18, s: 1.0 },
    { x: 252, y: 132, r: 104, s: 0.9 },
    { x: 138, y: 258, r: 30, s: 0.92 },
  ],
  basil: [
    { x: 160, y: 140, r: -32, s: 1.02 },
    { x: 236, y: 156, r: 28, s: 0.98 },
    { x: 198, y: 202, r: -14, s: 1.1 },
    { x: 142, y: 236, r: 46, s: 0.96 },
    { x: 244, y: 238, r: -54, s: 1.0 },
    { x: 196, y: 272, r: 18, s: 0.95 },
  ],
});

function renderToppingPiece(sprite, key, transform) {
  switch (sprite) {
    case 'pepperoni':
      return (
        <g key={key} transform={transform}>
          <circle cx="2" cy="3" r="20" fill="rgba(0,0,0,0.42)" />
          <circle cx="0" cy="0" r="19.5" fill="#7c1113" />
          <circle cx="0" cy="0" r="17.5" fill="url(#pepGrad)" />
          <circle cx="0" cy="0" r="15.5" fill="none" stroke="#53090a" strokeWidth="1.5" opacity="0.6" />
          <circle cx="-6" cy="-5" r="2.2" fill="#f6c7b6" opacity="0.52" />
          <circle cx="6" cy="-3" r="1.6" fill="#f6c7b6" opacity="0.45" />
          <circle cx="-3" cy="6" r="1.9" fill="#f6c7b6" opacity="0.48" />
          <circle cx="5" cy="5" r="1.4" fill="#f6c7b6" opacity="0.42" />
          <ellipse cx="-6" cy="-8" rx="6" ry="2.6" fill="#ff9e85" opacity="0.22" transform="rotate(-28)" />
        </g>
      );
    case 'chicken':
    case 'peri-chicken': {
      const isPeri = sprite === 'peri-chicken';
      return (
        <g key={key} transform={transform}>
          <path
            d="M-15 -7 C-10 -15 8 -14 16 -5 C20 3 13 13 2 14 C-10 14 -19 4 -15 -7 Z"
            fill="rgba(0,0,0,0.4)"
            transform="translate(2,3)"
          />
          <path
            d="M-15 -7 C-10 -15 8 -14 16 -5 C20 3 13 13 2 14 C-10 14 -19 4 -15 -7 Z"
            fill={isPeri ? 'url(#periChickGrad)' : 'url(#chickGrad)'}
            stroke={isPeri ? '#7c1a0a' : '#6f4216'}
            strokeWidth="1.1"
          />
          <path d="M-10 -3 L10 -6" stroke="#3b1b0a" strokeWidth="2.1" strokeLinecap="round" opacity="0.58" />
          <path d="M-11 3 L9 1" stroke="#3b1b0a" strokeWidth="1.9" strokeLinecap="round" opacity="0.52" />
          <path d="M-6 8 L7 7" stroke="#3b1b0a" strokeWidth="1.6" strokeLinecap="round" opacity="0.45" />
          {isPeri && (
            <>
              <circle cx="-4" cy="-5" r="1.3" fill="#ff3b1f" />
              <circle cx="6" cy="4" r="1.2" fill="#ffb547" />
            </>
          )}
        </g>
      );
    }
    case 'basil':
      return (
        <g key={key} transform={transform}>
          <path
            d="M0 -18 C11 -12 14 2 0 18 C-14 2 -11 -12 0 -18 Z"
            fill="rgba(0,0,0,0.36)"
            transform="translate(2,3)"
          />
          <path
            d="M0 -18 C11 -12 14 2 0 18 C-14 2 -11 -12 0 -18 Z"
            fill="url(#basilGrad)"
            stroke="#16421f"
            strokeWidth="1"
          />
          <path d="M0 -15 L0 16" stroke="#7fe38c" strokeWidth="1.2" opacity="0.55" />
          <path d="M0 -5 L6 -9 M0 2 L7 -2 M0 8 L5 5 M0 -4 L-6 -8 M0 3 L-7 -1" stroke="#7fe38c" strokeWidth="0.8" opacity="0.42" />
        </g>
      );
    case 'tomato':
      return (
        <g key={key} transform={transform}>
          <circle cx="2" cy="3" r="14" fill="rgba(0,0,0,0.38)" />
          <circle cx="0" cy="0" r="13.5" fill="#b91c1c" />
          <circle cx="0" cy="0" r="11" fill="#e53935" />
          <ellipse cx="-4.2" cy="0" rx="3.4" ry="6.2" fill="#991b1b" opacity="0.72" />
          <ellipse cx="4.2" cy="0" rx="3.4" ry="6.2" fill="#991b1b" opacity="0.72" />
          <circle cx="-4.2" cy="-2" r="1.1" fill="#fde68a" />
          <circle cx="-4.0" cy="2.2" r="1.1" fill="#fde68a" />
          <circle cx="4.2" cy="-1.8" r="1.1" fill="#fde68a" />
          <circle cx="4.0" cy="2.4" r="1.1" fill="#fde68a" />
          <ellipse cx="-4" cy="-6" rx="4.5" ry="1.8" fill="#ffffff" opacity="0.28" transform="rotate(-24)" />
        </g>
      );
    case 'mushroom':
      return (
        <g key={key} transform={transform}>
          <path
            d="M-16 1 C-16 -12 -6 -16 0 -16 C6 -16 16 -12 16 1 C16 6 10 7 6 5 L5 15 L-5 15 L-6 5 C-10 7 -16 6 -16 1 Z"
            fill="rgba(0,0,0,0.36)"
            transform="translate(2,3)"
          />
          <path
            d="M-16 1 C-16 -12 -6 -16 0 -16 C6 -16 16 -12 16 1 C16 6 10 7 6 5 L5 15 L-5 15 L-6 5 C-10 7 -16 6 -16 1 Z"
            fill="url(#mushGrad)"
            stroke="#5b4636"
            strokeWidth="1.2"
          />
          <path d="M-11 2 C-8 -5 8 -5 11 2" fill="none" stroke="#6d523d" strokeWidth="1.8" opacity="0.65" />
        </g>
      );
    case 'olive':
      return (
        <g key={key} transform={transform}>
          <circle cx="1.5" cy="2.5" r="10.5" fill="rgba(0,0,0,0.42)" />
          <circle cx="0" cy="0" r="10.5" fill="#1e1726" stroke="#3e314b" strokeWidth="1.1" />
          <circle cx="0" cy="0" r="4.6" fill="#0d0a10" />
          <path d="M-5 -5 A7 7 0 0 1 4 -6" fill="none" stroke="#a798bd" strokeWidth="1.6" strokeLinecap="round" opacity="0.45" />
        </g>
      );
    case 'pepper':
      return (
        <g key={key} transform={transform}>
          <path
            d="M-18 -4 C-8 -13 8 -13 18 -3 C16 2 8 -3 0 -3 C-8 -3 -15 3 -18 -4 Z"
            fill="rgba(0,0,0,0.34)"
            transform="translate(2,3)"
          />
          <path
            d="M-18 -4 C-8 -13 8 -13 18 -3 C16 2 8 -3 0 -3 C-8 -3 -15 3 -18 -4 Z"
            fill="url(#pepperGrad)"
            stroke="#9a2c0c"
            strokeWidth="1"
          />
          <path d="M-11 -6 C-4 -9 4 -9 11 -6" fill="none" stroke="#ffd28a" strokeWidth="1.2" opacity="0.45" />
        </g>
      );
    case 'jalapeno':
      return (
        <g key={key} transform={transform}>
          <circle cx="1.5" cy="2.5" r="11.5" fill="rgba(0,0,0,0.36)" />
          <circle cx="0" cy="0" r="11.5" fill="#2e6f29" stroke="#1b4717" strokeWidth="1.2" />
          <circle cx="0" cy="0" r="7.5" fill="#9bd96b" />
          <circle cx="0" cy="0" r="3.4" fill="#d9f99d" />
          <circle cx="-4" cy="-2" r="1" fill="#fef08a" />
          <circle cx="4" cy="1" r="1" fill="#fef08a" />
          <circle cx="0" cy="4.2" r="1" fill="#fef08a" />
        </g>
      );
    case 'onion':
      return (
        <g key={key} transform={transform}>
          <path
            d="M-17 4 C-12 -11 10 -12 17 2"
            fill="none"
            stroke="rgba(0,0,0,0.35)"
            strokeWidth="5.5"
            strokeLinecap="round"
            transform="translate(1.5,2.5)"
          />
          <path
            d="M-17 4 C-12 -11 10 -12 17 2"
            fill="none"
            stroke="#6d2254"
            strokeWidth="5.5"
            strokeLinecap="round"
          />
          <path
            d="M-15 3 C-10 -9 9 -10 15 1"
            fill="none"
            stroke="#e9c4df"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </g>
      );
    default:
      return null;
  }
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function safeColor(candidate, fallback) {
  return typeof candidate === 'string' && HEX_COLOR_RE.test(candidate.trim())
    ? candidate.trim()
    : fallback;
}

function getVisualMeta(item) {
  if (!item || typeof item !== 'object') return {};
  return item.visualMeta && typeof item.visualMeta === 'object' ? item.visualMeta : item;
}

export function IngredientSwatch({ item }) {
  const isBase = item.category === 'base';
  const isSauce = item.category === 'sauce';
  const isCheese = item.category === 'cheese';
  const vm = getVisualMeta(item);
  const sprite = typeof vm.sprite === 'string' ? vm.sprite : '';
  const startColor = safeColor(vm.crustTone || vm.sauceTint || vm.cheeseTint, '#ffb547');
  const endColor = safeColor(vm.rimShade || vm.sauceDeep || vm.cheeseBlister, '#8c4c1b');
  const cheeseBlister = safeColor(vm.cheeseBlister, '#d48d36');

  return (
    <span className="pr-ing-swatch" aria-hidden="true">
      <svg viewBox="0 0 44 44" width="38" height="38">
        <defs>
          <radialGradient id={`sw-${item.id}`} cx="38%" cy="32%" r="65%">
            <stop offset="0%" stopColor={startColor} />
            <stop offset="100%" stopColor={endColor} />
          </radialGradient>
        </defs>
        <rect x="1" y="1" width="42" height="42" rx="10" fill="#0d0d0f" stroke="rgba(255,245,230,0.12)" />
        {isBase && (
          <>
            <circle cx="22" cy="22" r="15" fill={`url(#sw-${item.id})`} stroke="#5a2e0d" strokeWidth="1.5" />
            <circle cx="22" cy="22" r="10.5" fill="#e6b779" opacity="0.45" />
            <circle cx="14" cy="12" r="1.5" fill="#3a1c08" opacity="0.65" />
            <circle cx="31" cy="28" r="1.8" fill="#3a1c08" opacity="0.6" />
          </>
        )}
        {isSauce && (
          <>
            <circle cx="22" cy="22" r="14" fill={`url(#sw-${item.id})`} />
            <path d="M13 20 Q22 14 31 21" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="2" strokeLinecap="round" />
          </>
        )}
        {isCheese && (
          <>
            <circle cx="22" cy="22" r="14" fill={`url(#sw-${item.id})`} />
            <circle cx="17" cy="18" r="3" fill={cheeseBlister} opacity="0.45" />
            <circle cx="27" cy="25" r="2.6" fill={cheeseBlister} opacity="0.45" />
          </>
        )}
        {!isBase && !isSauce && !isCheese && (
          <g transform="translate(22,22) scale(0.75)">
            <defs>
              <radialGradient id="pepGrad" cx="35%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#d93829" />
                <stop offset="100%" stopColor="#7a1111" />
              </radialGradient>
              <linearGradient id="chickGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#e8b878" />
                <stop offset="100%" stopColor="#9d6328" />
              </linearGradient>
              <linearGradient id="periChickGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#e0672a" />
                <stop offset="100%" stopColor="#8c230f" />
              </linearGradient>
              <linearGradient id="basilGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#46a34e" />
                <stop offset="100%" stopColor="#1b5926" />
              </linearGradient>
              <linearGradient id="mushGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#ccb69e" />
                <stop offset="100%" stopColor="#8a6c54" />
              </linearGradient>
              <linearGradient id="pepperGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#ff6500" />
                <stop offset="100%" stopColor="#c81e1e" />
              </linearGradient>
            </defs>
            {sprite && TOPPING_PLACEMENTS[sprite] ? (
              renderToppingPiece(sprite, `sw-piece-${item.id}`, '')
            ) : (
              <circle
                cx="0"
                cy="0"
                r="14"
                fill={item.category === 'meat' ? '#b83227' : '#3d8b47'}
                stroke="rgba(255,245,230,0.3)"
                strokeWidth="2"
              />
            )}
          </g>
        )}
      </svg>
    </span>
  );
}

export function RealisticPizzaStage({
  selectedSize,
  selectedBase,
  selectedSauce,
  selectedCheese,
  activeToppings,
  viewMode,
}) {
  const isExploded = viewMode === 'exploded';
  const baseKey = (selectedBase && (selectedBase.slug || selectedBase.id)) || '';
  const cheeseKey = (selectedCheese && (selectedCheese.slug || selectedCheese.id)) || '';
  const isCheeseBurst = baseKey === 'base-cheese-burst';
  const isThinCrust = baseKey === 'base-thin-crust';
  const isDoubleCheese = cheeseKey === 'cheese-double-mozz';

  const baseVm = getVisualMeta(selectedBase);
  const sauceVm = getVisualMeta(selectedSauce);
  const cheeseVm = getVisualMeta(selectedCheese);

  const crustTone = safeColor(baseVm.crustTone, '#c9853b');
  const rimShade = safeColor(baseVm.rimShade, '#8c4c1b');
  const sauceTint = safeColor(sauceVm.sauceTint, '#b91c1c');
  const sauceDeep = safeColor(sauceVm.sauceDeep, '#7f1111');
  const cheeseTint = safeColor(cheeseVm.cheeseTint, '#fff2d6');
  const cheeseBlister = safeColor(cheeseVm.cheeseBlister, '#d48d36');

  const sizeId = (selectedSize && selectedSize.id) || 'regular';
  const scale =
    (selectedSize && typeof selectedSize.scale === 'number' ? selectedSize.scale : null) ||
    (sizeId === 'large' ? 1.04 : sizeId === 'medium' ? 0.94 : 0.84);

  return (
    <div
      className={`pr-real-pizza-stage ${isExploded ? 'pr-real-pizza-stage--exploded' : ''}`}
      data-view-mode={viewMode}
      data-size={sizeId}
    >
      <div className="pr-real-pizza-glow" aria-hidden="true" />

      <div
        className="pr-real-pizza-rig"
        style={{
          transform: `scale(${scale})`,
        }}
      >
        {/* LAYER 1: ARTISAN BLISTERED CRUST */}
        <div className="pr-pizza-plane pr-pizza-plane--crust">
          <svg viewBox="0 0 400 400" className="pr-pizza-svg" aria-hidden="true">
            <defs>
              <radialGradient id="crustRimGrad" cx="46%" cy="42%" r="54%">
                <stop offset="72%" stopColor={crustTone} />
                <stop offset="88%" stopColor={rimShade} />
                <stop offset="100%" stopColor="#3c1b08" />
              </radialGradient>
              <radialGradient id="doughFloorGrad" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#f3d6a2" />
                <stop offset="82%" stopColor={crustTone} />
                <stop offset="100%" stopColor={rimShade} />
              </radialGradient>
            </defs>

            {/* Realistic floor drop shadow */}
            <ellipse cx="204" cy="212" rx="182" ry="180" fill="rgba(0, 0, 0, 0.72)" />

            {/* Outer baked crust rim */}
            <circle cx="200" cy="200" r="178" fill="url(#crustRimGrad)" />

            {/* Cheese-stuffed glowing rim accent if selected */}
            {isCheeseBurst && (
              <circle
                cx="200"
                cy="200"
                r="161"
                fill="none"
                stroke="#ffdf8e"
                strokeWidth="7"
                strokeDasharray="24 9"
                opacity="0.72"
              />
            )}

            {/* Inner baked dough bed */}
            <circle
              cx="200"
              cy="200"
              r={isThinCrust ? 162 : 148}
              fill="url(#doughFloorGrad)"
            />

            {/* Organic wood-oven crust leopard blisters */}
            <g fill="#2b1205" opacity="0.65">
              <ellipse cx="98" cy="76" rx="10" ry="6" transform="rotate(-34 98 76)" />
              <ellipse cx="294" cy="74" rx="12" ry="6" transform="rotate(32 294 74)" />
              <ellipse cx="352" cy="186" rx="7" ry="13" transform="rotate(6 352 186)" />
              <ellipse cx="312" cy="316" rx="11" ry="6" transform="rotate(-42 312 316)" />
              <ellipse cx="142" cy="348" rx="13" ry="6" transform="rotate(14 142 348)" />
              <ellipse cx="52" cy="236" rx="6" ry="11" transform="rotate(-12 52 236)" />
              <ellipse cx="64" cy="132" rx="8" ry="5" transform="rotate(-55 64 132)" />
              <ellipse cx="218" cy="38" rx="11" ry="5" />
            </g>

            {/* Warm golden rim highlights */}
            <circle
              cx="200"
              cy="200"
              r="166"
              fill="none"
              stroke="rgba(255, 224, 174, 0.28)"
              strokeWidth="4"
              strokeDasharray="58 26"
            />
          </svg>
        </div>

        {/* LAYER 2: GLOSSY SIGNATURE SAUCE */}
        <div className="pr-pizza-plane pr-pizza-plane--sauce">
          <svg viewBox="0 0 400 400" className="pr-pizza-svg" aria-hidden="true">
            <defs>
              <radialGradient id="sauceSpreadGrad" cx="44%" cy="40%" r="56%">
                <stop offset="0%" stopColor={sauceTint} />
                <stop offset="80%" stopColor={sauceDeep} />
                <stop offset="100%" stopColor={sauceDeep} stopOpacity="0.88" />
              </radialGradient>
            </defs>
            <path
              d="M200 58 C272 56 340 112 343 196 C346 276 284 342 198 342 C116 342 57 278 58 200 C59 120 124 60 200 58 Z"
              fill="url(#sauceSpreadGrad)"
            />
            {/* Ladle swirl & crushed herb texture */}
            <circle
              cx="200"
              cy="200"
              r="102"
              fill="none"
              stroke="rgba(255,255,255,0.12)"
              strokeWidth="12"
              strokeDasharray="48 32"
            />
            <circle
              cx="200"
              cy="200"
              r="62"
              fill="none"
              stroke="rgba(0,0,0,0.16)"
              strokeWidth="8"
              strokeDasharray="34 26"
            />
          </svg>
        </div>

        {/* LAYER 3: MELTED BLISTERED CHEESE */}
        <div className="pr-pizza-plane pr-pizza-plane--cheese">
          <svg viewBox="0 0 400 400" className="pr-pizza-svg" aria-hidden="true">
            <defs>
              <radialGradient id="cheeseMeltGrad" cx="45%" cy="38%" r="56%">
                <stop offset="0%" stopColor="#fff9eb" />
                <stop offset="55%" stopColor={cheeseTint} />
                <stop offset="100%" stopColor={cheeseBlister} />
              </radialGradient>
            </defs>
            <path
              d="M204 72 C252 68 294 94 316 134 C338 174 334 234 308 274 C282 314 236 334 188 328 C142 322 96 298 78 250 C62 204 74 142 108 106 C136 78 168 74 204 72 Z"
              fill="url(#cheeseMeltGrad)"
              opacity={isDoubleCheese ? 0.96 : 0.88}
            />
            {/* Secondary melted mozzarella islands for realistic organic pools */}
            <circle cx="152" cy="146" r="38" fill={cheeseTint} opacity="0.65" />
            <circle cx="248" cy="158" r="42" fill={cheeseTint} opacity="0.6" />
            <circle cx="204" cy="248" r="46" fill={cheeseTint} opacity="0.65" />
            <circle cx="144" cy="232" r="32" fill={cheeseTint} opacity="0.58" />
            {/* Toasted golden oven cheese blisters */}
            <g fill={cheeseBlister} opacity="0.52">
              <ellipse cx="164" cy="134" rx="12" ry="8" transform="rotate(-18 164 134)" />
              <ellipse cx="244" cy="144" rx="14" ry="9" transform="rotate(24 244 144)" />
              <ellipse cx="268" cy="224" rx="11" ry="7" transform="rotate(-10 268 224)" />
              <ellipse cx="146" cy="252" rx="13" ry="8" transform="rotate(32 146 252)" />
              <ellipse cx="204" cy="196" rx="15" ry="9" transform="rotate(-12 204 196)" />
              <ellipse cx="118" cy="194" rx="9" ry="6" transform="rotate(40 118 194)" />
            </g>
          </svg>
        </div>

        {/* LAYER 4: REALISTIC CULINARY TOPPINGS */}
        <div className="pr-pizza-plane pr-pizza-plane--toppings">
          <svg viewBox="0 0 400 400" className="pr-pizza-svg" aria-hidden="true">
            <defs>
              <radialGradient id="pepGrad" cx="35%" cy="30%" r="70%">
                <stop offset="0%" stopColor="#d93829" />
                <stop offset="100%" stopColor="#7a1111" />
              </radialGradient>
              <linearGradient id="chickGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#e8b878" />
                <stop offset="100%" stopColor="#9d6328" />
              </linearGradient>
              <linearGradient id="periChickGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#e0672a" />
                <stop offset="100%" stopColor="#8c230f" />
              </linearGradient>
              <linearGradient id="basilGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#46a34e" />
                <stop offset="100%" stopColor="#1b5926" />
              </linearGradient>
              <linearGradient id="mushGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#ccb69e" />
                <stop offset="100%" stopColor="#8a6c54" />
              </linearGradient>
              <linearGradient id="pepperGrad" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#ff6500" />
                <stop offset="100%" stopColor="#c81e1e" />
              </linearGradient>
            </defs>

            {activeToppings.map((topping) => {
              const tvm = getVisualMeta(topping);
              const sprite = typeof tvm.sprite === 'string' ? tvm.sprite : '';
              const positions = TOPPING_PLACEMENTS[sprite] || [];
              if (positions.length === 0) {
                const fallbackColor = topping.category === 'meat' ? '#b83227' : '#3d8b47';
                return (
                  <g key={topping.id} className="pr-topping-group">
                    {[
                      [160, 145],
                      [235, 160],
                      [190, 210],
                      [145, 240],
                      [245, 245],
                    ].map(([cx, cy], idx) => (
                      <circle
                        key={`${topping.id}-fb-${idx}`}
                        cx={cx}
                        cy={cy}
                        r="11"
                        fill={fallbackColor}
                        opacity="0.88"
                      />
                    ))}
                  </g>
                );
              }
              return (
                <g key={topping.id} className="pr-topping-group">
                  {positions.map((pos, idx) =>
                    renderToppingPiece(
                      sprite,
                      `${topping.id}-${idx}`,
                      `translate(${pos.x}, ${pos.y}) rotate(${pos.r}) scale(${pos.s})`
                    )
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Upright crisp layer callouts rendered outside the 3D tilted planes */}
      {isExploded && (
        <ul className="pr-exploded-legend" aria-label="Exploded pizza layers">
          <li>
            <span>04</span> {activeToppings.length} Topping{activeToppings.length === 1 ? '' : 's'}
          </li>
          <li>
            <span>03</span> {(selectedCheese && selectedCheese.name) || 'Cheese'}
          </li>
          <li>
            <span>02</span> {(selectedSauce && selectedSauce.name) || 'Sauce'}
          </li>
          <li>
            <span>01</span> {(selectedBase && selectedBase.name) || 'Crust'}
          </li>
        </ul>
      )}
    </div>
  );
}
