/**
 * PIZZA RUSH — Centralized Verified Local Asset Registry & Currency Formatter
 *
 * Maps backend verified image keys (Step 16 catalogSeedData / adminCatalogValidators)
 * to Vite-bundled local studio assets. Prevents unrelated pizza photos from displaying
 * as photographs of beverages or desserts by providing honest branded fallbacks until
 * dedicated beverage/dessert studio assets are added.
 */

import heroPizzaImg from '../assets/images/hero-pizza.jpg';
import deconstructedPizzaImg from '../assets/images/deconstructed-pizza.jpg';
import pepperoniPizzaImg from '../assets/images/pizza-pepperoni.jpg';
import chickenPizzaImg from '../assets/images/pizza-chicken.jpg';
import spicyChickenPizzaImg from '../assets/images/pizza-spicy-chicken.jpg';
import veggiePizzaImg from '../assets/images/pizza-veggie.jpg';
import brandOvenImg from '../assets/images/brand-oven.jpg';
import cheesePullSliceImg from '../assets/images/cheese-pull-slice.jpg';
import chefDoughImg from '../assets/images/chef-dough.jpg';

export const BRAND_VISUAL_ASSETS = Object.freeze({
  heroPizza: heroPizzaImg,
  deconstructedPizza: deconstructedPizzaImg,
  pepperoni: pepperoniPizzaImg,
  chicken: chickenPizzaImg,
  spicyChicken: spicyChickenPizzaImg,
  veggie: veggiePizzaImg,
  brandOven: brandOvenImg,
  cheesePullSlice: cheesePullSliceImg,
  chefDough: chefDoughImg,
});

export const VERIFIED_IMAGE_KEY_MAP = Object.freeze({
  'hero-pizza.jpg': heroPizzaImg,
  'deconstructed-pizza.jpg': deconstructedPizzaImg,
  'pizza-pepperoni.jpg': pepperoniPizzaImg,
  'pizza-chicken.jpg': chickenPizzaImg,
  'pizza-spicy-chicken.jpg': spicyChickenPizzaImg,
  'pizza-veggie.jpg': veggiePizzaImg,
  'brand-oven.jpg': brandOvenImg,
  'cheese-pull-slice.jpg': cheesePullSliceImg,
  'chef-dough.jpg': chefDoughImg,
});

export const VERIFIED_IMAGE_KEYS = Object.freeze(Object.keys(VERIFIED_IMAGE_KEY_MAP));

const PIZZA_SPECIFIC_ASSET_KEYS = new Set([
  'hero-pizza.jpg',
  'deconstructed-pizza.jpg',
  'pizza-pepperoni.jpg',
  'pizza-chicken.jpg',
  'pizza-spicy-chicken.jpg',
  'pizza-veggie.jpg',
  'cheese-pull-slice.jpg',
  'brand-oven.jpg',
]);

// Honest, neutral dark Cinematic Inferno SVG fallbacks for beverages/desserts
// where dedicated local studio photography is pending (zero unrelated pizza photos).
const DRINK_FALLBACK_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><defs><radialGradient id="g" cx="50%" cy="42%" r="60%"><stop offset="0%" stop-color="#3b1b0e"/><stop offset="100%" stop-color="#0d0d0d"/></radialGradient></defs><rect width="600" height="600" fill="url(#g)"/><g fill="none" stroke="#FFB547" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M225 170h150l-22 250a28 28 0 0 1-28 26h-50a28 28 0 0 1-28-26z"/><path d="M234 250h132" stroke="#FF6500" stroke-width="5"/><circle cx="290" cy="215" r="14" stroke="#FFF5E6" stroke-width="4"/><circle cx="326" cy="295" r="10" stroke="#FFF5E6" stroke-width="3"/><path d="M325 170l30-60" stroke="#D71920" stroke-width="7"/></g><text x="300" y="510" text-anchor="middle" fill="#FFF5E6" opacity="0.72" font-family="sans-serif" font-size="22" letter-spacing="4">CRAFT BEVERAGE</text></svg>'
)}`;

const DESSERT_FALLBACK_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><defs><radialGradient id="g" cx="50%" cy="42%" r="60%"><stop offset="0%" stop-color="#361414"/><stop offset="100%" stop-color="#0d0d0d"/></radialGradient></defs><rect width="600" height="600" fill="url(#g)"/><g fill="none" stroke="#FFB547" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"><path d="M180 390h240" stroke="#FFF5E6" opacity="0.6"/><path d="M220 390v-115c0-38 34-65 80-65s80 27 80 65v115z"/><path d="M220 285c26 24 54 0 80 20s54-4 80-20" stroke="#FF6500" stroke-width="6"/><path d="M275 180c0-18 14-26 25-40 11 14 25 22 25 40" stroke="#D71920"/></g><text x="300" y="510" text-anchor="middle" fill="#FFF5E6" opacity="0.72" font-family="sans-serif" font-size="22" letter-spacing="4">ARTISAN DESSERT</text></svg>'
)}`;

const NEUTRAL_FALLBACK_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600"><rect width="600" height="600" fill="#121212"/><circle cx="300" cy="275" r="90" fill="none" stroke="#FF6500" stroke-width="6" opacity="0.7"/><text x="300" y="450" text-anchor="middle" fill="#FFF5E6" opacity="0.7" font-family="sans-serif" font-size="22" letter-spacing="4">PIZZA RUSH</text></svg>'
)}`;

export const CATEGORY_VISUAL_META = Object.freeze({
  classic: {
    description: 'Fresh mozzarella, crushed tomato & basil',
    image: veggiePizzaImg,
  },
  chicken: {
    description: 'Smoky glazed & flame-grilled chicken',
    image: chickenPizzaImg,
  },
  'meat-lovers': {
    description: 'Crisp cupped pepperoni & bold savory cuts',
    image: pepperoniPizzaImg,
  },
  vegetarian: {
    description: 'Roasted peppers, olives & garden herbs',
    image: veggiePizzaImg,
  },
  spicy: {
    description: 'Peri-peri chicken, chilies & fiery glaze',
    image: spicyChickenPizzaImg,
  },
  sides: {
    description: 'Warm oven-baked garlic bread & dough pairings',
    image: chefDoughImg,
  },
  drinks: {
    description: 'Chilled citrus & sparkling coolers',
    image: DRINK_FALLBACK_SVG,
  },
  desserts: {
    description: 'Warm rich chocolate finishes',
    image: DESSERT_FALLBACK_SVG,
  },
});

export const SIZE_VISUAL_SCALE = Object.freeze({
  regular: 0.84,
  medium: 0.94,
  large: 1.04,
});

/**
 * Resolves a backend image asset key to a bundled Vite asset or an honest
 * category-appropriate fallback when a dedicated photo is not yet available.
 */
export function resolveProductImage(imageKey, { itemKind = 'pizza', category = '' } = {}) {
  const key = typeof imageKey === 'string' ? imageKey.trim() : '';

  // Never show unrelated pizza/oven photography for drinks or desserts.
  if (itemKind === 'drink' || category === 'drinks') {
    if (!key || PIZZA_SPECIFIC_ASSET_KEYS.has(key)) {
      return DRINK_FALLBACK_SVG;
    }
  }
  if (itemKind === 'dessert' || category === 'desserts') {
    if (!key || PIZZA_SPECIFIC_ASSET_KEYS.has(key)) {
      return DESSERT_FALLBACK_SVG;
    }
  }

  if (key && VERIFIED_IMAGE_KEY_MAP[key]) {
    return VERIFIED_IMAGE_KEY_MAP[key];
  }

  return NEUTRAL_FALLBACK_SVG;
}

export function formatCurrency(minorUnits, currency = 'INR') {
  const major = (Number(minorUnits) || 0) / 100;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: major % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `₹${major.toFixed(0)}`;
  }
}
