/**
 * PIZZA RUSH — FUTURE EDITION
 * Isolated Development Preview Catalog & Builder Fixtures.
 *
 * IMPORTANT: These fixtures are strictly for frontend UI/UX preview until
 * Phase 04/05 catalog, inventory, cart, and order APIs are connected.
 * All prices are stored in integer minor currency units (INR paise, matching
 * server/models/Pizza.js, Ingredient.js, and Order.js).
 * Client-calculated totals are NEVER authoritative for real payments.
 */

import heroPizzaImg from '../assets/images/hero-pizza.jpg';
import deconstructedPizzaImg from '../assets/images/deconstructed-pizza.jpg';
import pepperoniPizzaImg from '../assets/images/pizza-pepperoni.jpg';
import chickenPizzaImg from '../assets/images/pizza-chicken.jpg';
import veggiePizzaImg from '../assets/images/pizza-veggie.jpg';
import brandOvenImg from '../assets/images/brand-oven.jpg';

export const PREVIEW_CURRENCY = 'INR';
export const PREVIEW_DELIVERY_FEE_PAISE = 4900; // ₹49.00 preview flat delivery fee

export const VISUAL_ASSETS = Object.freeze({
  heroPizza: heroPizzaImg,
  deconstructedPizza: deconstructedPizzaImg,
  pepperoni: pepperoniPizzaImg,
  chicken: chickenPizzaImg,
  veggie: veggiePizzaImg,
  brandOven: brandOvenImg,
});

export function formatCurrency(minorUnits, currency = PREVIEW_CURRENCY) {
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

export const PREVIEW_CATEGORIES = Object.freeze([
  { id: 'all', label: 'All Items', description: 'Complete preview showcase' },
  { id: 'classic', label: 'Classic Pizzas', description: 'Timeless stone-baked icons' },
  { id: 'chicken', label: 'Chicken Pizzas', description: 'Smoky flame-grilled poultry' },
  { id: 'meat-lovers', label: 'Meat Lovers', description: 'Double-cured bold meats' },
  { id: 'vegetarian', label: 'Vegetarian', description: 'Fire-roasted garden harvests' },
  { id: 'spicy', label: 'Spicy Specials', description: 'Chili-infused high heat' },
  { id: 'sides', label: 'Sides', description: 'Oven-baked starters' },
  { id: 'drinks', label: 'Drinks', description: 'Chilled craft refreshers' },
  { id: 'desserts', label: 'Desserts', description: 'Warm sweet finishes' },
]);

export const PIZZA_SIZES = Object.freeze([
  { id: 'regular', label: 'Regular (9")', multiplier: 1, priceDeltaPaise: 0 },
  { id: 'medium', label: 'Medium (12")', multiplier: 1.35, priceDeltaPaise: 14000 },
  { id: 'large', label: 'Large (15")', multiplier: 1.75, priceDeltaPaise: 26000 },
]);

export const PREVIEW_MENU_ITEMS = Object.freeze([
  {
    id: 'preview-inferno-pepperoni',
    name: 'Inferno Cupped Pepperoni',
    category: 'meat-lovers',
    tags: ['spicy', 'meat-lovers'],
    description:
      'Crisp cupped pepperoni, blistered sourdough crust, San Marzano tomato base, bubbling aged mozzarella, and hot chili-honey drizzle.',
    ingredientsSummary: 'Sourdough Base · San Marzano Sauce · Aged Mozzarella · Cupped Pepperoni · Chili Honey',
    basePricePaise: 49900,
    image: pepperoniPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Hot',
    prepWindow: 'Preview Only',
    featured: true,
  },
  {
    id: 'preview-smoked-fire-chicken',
    name: 'Smoked Fire-Grilled Chicken',
    category: 'chicken',
    tags: ['chicken'],
    description:
      'Flame-charred herb chicken, caramelized purple onions, golden cheddar-mozzarella melt, and smoky hickory BBQ finish.',
    ingredientsSummary: 'Artisan Crust · Smoky BBQ Glaze · Mozzarella & Cheddar · Charred Chicken · Red Onion',
    basePricePaise: 47900,
    image: chickenPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Mild',
    prepWindow: 'Preview Only',
    featured: true,
  },
  {
    id: 'preview-ember-margherita',
    name: 'Volcanic Ember Margherita',
    category: 'classic',
    tags: ['classic', 'vegetarian'],
    description:
      '72-hour fermented dough, crushed vine tomatoes, fresh Fior di Latte pearls, cold-pressed olive oil, and torn emerald basil.',
    ingredientsSummary: '72h Sourdough · San Marzano Tomato · Fior di Latte · Fresh Basil · Olive Oil',
    basePricePaise: 34900,
    image: veggiePizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'None',
    prepWindow: 'Preview Only',
    featured: true,
  },
  {
    id: 'preview-mediterranean-roast',
    name: 'Fire-Roasted Garden Harvest',
    category: 'vegetarian',
    tags: ['vegetarian'],
    description:
      'Blistered cherry tomatoes, charred tri-color bell peppers, Kalamata olives, garlic confit, and fresh mozzarella on crisp crust.',
    ingredientsSummary: 'Thin Stone Crust · Herb Tomato Sauce · Mozzarella · Roasted Peppers · Kalamata Olives',
    basePricePaise: 39900,
    image: veggiePizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'None',
    prepWindow: 'Preview Only',
    featured: true,
  },
  {
    id: 'preview-diavola-heat',
    name: 'Crimson Diavola Blaze',
    category: 'spicy',
    tags: ['spicy', 'meat-lovers'],
    description:
      'Double spicy pepperoni, pickled jalapeños, crushed Calabrian chili flakes, smoked provolone, and charred garlic oil.',
    ingredientsSummary: 'Charred Crust · Spicy Arrabbiata · Smoked Provolone · Pepperoni · Jalapeños',
    basePricePaise: 52900,
    image: pepperoniPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Extra Hot',
    prepWindow: 'Preview Only',
    featured: true,
  },
  {
    id: 'preview-peri-chicken-fusion',
    name: 'Peri-Peri Ember Chicken',
    category: 'chicken',
    tags: ['chicken', 'spicy'],
    description:
      'Fiery peri-peri roasted chicken, blistered red onions, sweet corn, mozzarella blend, and cooling herb crema swirl.',
    ingredientsSummary: 'Pan Crust · Peri-Peri Sauce · Mozzarella · Grilled Chicken · Sweet Corn',
    basePricePaise: 48900,
    image: chickenPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Medium',
    prepWindow: 'Preview Only',
    featured: true,
  },
  {
    id: 'preview-garlic-knots',
    name: 'Charred Garlic Butter Knots',
    category: 'sides',
    tags: ['sides', 'vegetarian'],
    description:
      'Six hand-tied sourdough knots brushed with roasted garlic herb butter and dusted with aged hard cheese.',
    ingredientsSummary: 'Sourdough · Roasted Garlic Butter · Parsley · Marinara Dip',
    basePricePaise: 17900,
    image: brandOvenImg,
    available: true,
    isPizza: false,
    heatLevel: 'None',
    prepWindow: 'Preview Only',
    featured: false,
  },
  {
    id: 'preview-blood-orange-fizz',
    name: 'Sparkling Blood Orange Cooler',
    category: 'drinks',
    tags: ['drinks', 'vegetarian'],
    description:
      'Crisp chilled botanical citrus spritz with blood orange notes and crushed mint.',
    ingredientsSummary: 'Sparkling Water · Blood Orange Extract · Fresh Mint',
    basePricePaise: 12900,
    image: heroPizzaImg,
    available: true,
    isPizza: false,
    heatLevel: 'None',
    prepWindow: 'Preview Only',
    featured: false,
  },
  {
    id: 'preview-molten-lava-cake',
    name: 'Obsidian Molten Chocolate Cake',
    category: 'desserts',
    tags: ['desserts', 'vegetarian'],
    description:
      'Warm dark cocoa sponge baked to order with a flowing bittersweet chocolate center.',
    ingredientsSummary: '70% Dark Cocoa · Butter · Warm Ganache Center',
    basePricePaise: 19900,
    image: brandOvenImg,
    available: false, // Demonstrates honest out-of-stock UI state
    isPizza: false,
    heatLevel: 'None',
    prepWindow: 'Preview Only',
    featured: false,
  },
]);

/**
 * Builder ingredients aligned strictly with server/models/Ingredient.js categories:
 * base | sauce | cheese | vegetable | meat
 */
export const PREVIEW_BUILDER_INGREDIENTS = Object.freeze({
  base: [
    { id: 'base-sourdough', name: '72h Artisan Sourdough', category: 'base', pricePaise: 19900, available: true, layerColor: '#d49450', note: 'Airy blistered rim' },
    { id: 'base-thin-crust', name: 'Crispy Roman Thin Crust', category: 'base', pricePaise: 17900, available: true, layerColor: '#c98842', note: 'Crackling light crunch' },
    { id: 'base-pan-gold', name: 'Golden Cast-Iron Pan', category: 'base', pricePaise: 21900, available: true, layerColor: '#b87633', note: 'Caramelized deep edge' },
    { id: 'base-whole-wheat', name: 'Stoneground Whole Wheat', category: 'base', pricePaise: 20900, available: true, layerColor: '#9c6632', note: 'Nutty whole-grain dough' },
    { id: 'base-cheese-burst', name: 'Molten Cheese-Stuffed Rim', category: 'base', pricePaise: 25900, available: true, layerColor: '#e0a44d', note: 'Rich melted crust edge' },
  ],
  sauce: [
    { id: 'sauce-san-marzano', name: 'San Marzano Classic Red', category: 'sauce', pricePaise: 3900, available: true, layerColor: '#c81e1e', note: 'Bright vine-ripened tomato' },
    { id: 'sauce-arrabbiata', name: 'Fiery Calabrian Arrabbiata', category: 'sauce', pricePaise: 4900, available: true, layerColor: '#e11d2e', note: 'Garlic & crushed chili heat' },
    { id: 'sauce-smoky-bbq', name: 'Hickory Ember BBQ', category: 'sauce', pricePaise: 4900, available: true, layerColor: '#7c2d12', note: 'Sweet-smoky glaze' },
    { id: 'sauce-garlic-alfredo', name: 'Roasted Garlic Cream', category: 'sauce', pricePaise: 5900, available: true, layerColor: '#f3e5ab', note: 'Velvety roasted garlic base' },
    { id: 'sauce-basil-pesto', name: 'Genovese Basil Pesto', category: 'sauce', pricePaise: 6900, available: true, layerColor: '#2f6f3e', note: 'Fresh basil & toasted pine' },
  ],
  cheese: [
    { id: 'cheese-mozzarella', name: 'Fior di Latte Mozzarella', category: 'cheese', pricePaise: 6900, available: true, layerColor: '#fff4df', note: 'Classic creamy melt' },
    { id: 'cheese-double-mozz', name: 'Double Pull Mozzarella', category: 'cheese', pricePaise: 10900, available: true, layerColor: '#ffebc2', note: 'Extra stretch & golden blister' },
    { id: 'cheese-smoked-provolone', name: 'Smoked Provolone Blend', category: 'cheese', pricePaise: 9900, available: true, layerColor: '#f7d58b', note: 'Savory oak-smoked finish' },
    { id: 'cheese-aged-cheddar', name: 'Sharp Aged Cheddar Melt', category: 'cheese', pricePaise: 8900, available: true, layerColor: '#ffba49', note: 'Bold golden tang' },
  ],
  vegetable: [
    { id: 'veg-basil', name: 'Fresh Emerald Basil', category: 'vegetable', pricePaise: 2900, available: true, layerColor: '#22c55e' },
    { id: 'veg-cherry-tomato', name: 'Blistered Cherry Tomatoes', category: 'vegetable', pricePaise: 3900, available: true, layerColor: '#ef4444' },
    { id: 'veg-bell-peppers', name: 'Charred Bell Peppers', category: 'vegetable', pricePaise: 3900, available: true, layerColor: '#f97316' },
    { id: 'veg-mushrooms', name: 'Wood-Roasted Mushrooms', category: 'vegetable', pricePaise: 4900, available: true, layerColor: '#a8a29e' },
    { id: 'veg-olives', name: 'Kalamata Black Olives', category: 'vegetable', pricePaise: 4900, available: true, layerColor: '#3f3f46' },
    { id: 'veg-jalapeno', name: 'Pickled Green Jalapeños', category: 'vegetable', pricePaise: 3500, available: true, layerColor: '#84cc16' },
    { id: 'veg-red-onion', name: 'Caramelized Red Onions', category: 'vegetable', pricePaise: 3500, available: true, layerColor: '#a855f7' },
  ],
  meat: [
    { id: 'meat-pepperoni', name: 'Crispy Cupped Pepperoni', category: 'meat', pricePaise: 9900, available: true, layerColor: '#b91c1c' },
    { id: 'meat-grilled-chicken', name: 'Flame-Grilled Herb Chicken', category: 'meat', pricePaise: 8900, available: true, layerColor: '#d97706' },
    { id: 'meat-peri-chicken', name: 'Peri-Peri Spiced Chicken', category: 'meat', pricePaise: 9500, available: true, layerColor: '#ea580c' },
    { id: 'meat-smoked-sausage', name: 'Smoked Italian Sausage', category: 'meat', pricePaise: 10900, available: false, layerColor: '#991b1b' },
  ],
});

export const ORDER_TRACKING_STAGES = Object.freeze([
  {
    id: 'order_received',
    label: 'Order Confirmed',
    description: 'Verified payment received and ticket sent to the kitchen queue.',
  },
  {
    id: 'in_kitchen',
    label: 'Preparing & Baking',
    description: 'Dough hand-stretched, topped to spec, and baked in our volcanic stone oven.',
  },
  {
    id: 'sent_to_delivery',
    label: 'Out for Delivery',
    description: 'Sealed in an insulated heat-lock box and dispatched to your address.',
  },
  {
    id: 'delivered',
    label: 'Delivered',
    description: 'Order completed and handed off hot at your doorstep.',
  },
]);
