/**
 * PIZZA RUSH — CINEMATIC INFERNO EDITION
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
import spicyChickenPizzaImg from '../assets/images/pizza-spicy-chicken.jpg';
import veggiePizzaImg from '../assets/images/pizza-veggie.jpg';
import brandOvenImg from '../assets/images/brand-oven.jpg';
import cheesePullSliceImg from '../assets/images/cheese-pull-slice.jpg';
import chefDoughImg from '../assets/images/chef-dough.jpg';

export const PREVIEW_CURRENCY = 'INR';
export const PREVIEW_DELIVERY_FEE_PAISE = 4900; // ₹49 preview delivery estimate

export const VISUAL_ASSETS = Object.freeze({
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
  { id: 'all', label: 'All Items', description: 'Complete menu collection', image: heroPizzaImg },
  {
    id: 'classic',
    label: 'Classic Pizzas',
    description: 'Fresh mozzarella, crushed tomato & basil',
    image: veggiePizzaImg,
  },
  {
    id: 'chicken',
    label: 'Chicken Pizzas',
    description: 'Smoky glazed & flame-grilled chicken',
    image: chickenPizzaImg,
  },
  {
    id: 'meat-lovers',
    label: 'Meat Lovers',
    description: 'Crisp cupped pepperoni & bold savory cuts',
    image: pepperoniPizzaImg,
  },
  {
    id: 'vegetarian',
    label: 'Vegetarian',
    description: 'Roasted peppers, olives & garden herbs',
    image: veggiePizzaImg,
  },
  {
    id: 'spicy',
    label: 'Spicy',
    description: 'Peri-peri chicken, chilies & fiery glaze',
    image: spicyChickenPizzaImg,
  },
  {
    id: 'sides',
    label: 'Sides',
    description: 'Warm oven-baked garlic bread & knots',
    image: chefDoughImg,
  },
  {
    id: 'drinks',
    label: 'Drinks',
    description: 'Chilled citrus & sparkling coolers',
    image: cheesePullSliceImg,
  },
  {
    id: 'desserts',
    label: 'Desserts',
    description: 'Warm rich chocolate finishes',
    image: brandOvenImg,
  },
]);

export const PIZZA_SIZES = Object.freeze([
  { id: 'regular', label: 'Regular (9")', shortLabel: 'Regular', scale: 0.84, priceDeltaPaise: 0 },
  { id: 'medium', label: 'Medium (12")', shortLabel: 'Medium', scale: 0.94, priceDeltaPaise: 14000 },
  { id: 'large', label: 'Large (15")', shortLabel: 'Large', scale: 1.04, priceDeltaPaise: 26000 },
]);

export const PREVIEW_MENU_ITEMS = Object.freeze([
  {
    id: 'preview-inferno-pepperoni',
    name: 'Inferno Cupped Pepperoni',
    category: 'meat-lovers',
    tags: ['spicy', 'meat-lovers'],
    description:
      'Crisp cupped pepperoni, blistered artisan crust, rich crushed tomato sauce, bubbling mozzarella, and a warm chili-honey finish.',
    ingredientsSummary: 'Artisan Crust · Crushed Tomato · Mozzarella · Cupped Pepperoni · Chili Honey',
    basePricePaise: 49900,
    image: pepperoniPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Hot',
    featured: true,
  },
  {
    id: 'preview-peri-chicken-fusion',
    name: 'Peri-Peri Ember Chicken',
    category: 'spicy',
    tags: ['chicken', 'spicy'],
    description:
      'Charred peri-peri spiced chicken chunks, blistered red onions, golden sweet corn, red chili slices, and bubbling mozzarella.',
    ingredientsSummary: 'Blistered Crust · Peri-Peri Sauce · Mozzarella · Spiced Chicken · Red Chili',
    basePricePaise: 48900,
    image: spicyChickenPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Hot',
    featured: true,
  },
  {
    id: 'preview-smoked-fire-chicken',
    name: 'Smoked BBQ Fire Chicken',
    category: 'chicken',
    tags: ['chicken'],
    description:
      'Flame-grilled herb chicken, caramelized red onions, cheddar-mozzarella melt, and a rich smoky barbecue glaze.',
    ingredientsSummary: 'Hand-Stretched Crust · Smoky BBQ · Mozzarella & Cheddar · Grilled Chicken',
    basePricePaise: 47900,
    image: chickenPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Mild',
    featured: true,
  },
  {
    id: 'preview-ember-margherita',
    name: 'Classic Ember Margherita',
    category: 'classic',
    tags: ['classic', 'vegetarian'],
    description:
      'Hand-stretched blistered crust topped with crushed vine tomatoes, creamy fresh mozzarella, olive oil, and torn basil leaves.',
    ingredientsSummary: 'Artisan Crust · Vine Tomato · Fresh Mozzarella · Fresh Basil · Olive Oil',
    basePricePaise: 34900,
    image: veggiePizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'None',
    featured: true,
  },
  {
    id: 'preview-diavola-heat',
    name: 'Crimson Diavola Blaze',
    category: 'meat-lovers',
    tags: ['spicy', 'meat-lovers'],
    description:
      'Double crisp pepperoni, fiery red chili flakes, smoked provolone, spicy tomato base, and roasted garlic oil.',
    ingredientsSummary: 'Crisp Crust · Spicy Tomato · Smoked Provolone · Double Pepperoni · Chili',
    basePricePaise: 52900,
    image: heroPizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'Extra Hot',
    featured: true,
  },
  {
    id: 'preview-mediterranean-roast',
    name: 'Roasted Garden Harvest',
    category: 'vegetarian',
    tags: ['vegetarian'],
    description:
      'Sweet cherry tomatoes, roasted bell peppers, Kalamata olives, fresh basil, and melted mozzarella on a crisp crust.',
    ingredientsSummary: 'Thin Crust · Herb Tomato · Mozzarella · Bell Peppers · Kalamata Olives',
    basePricePaise: 39900,
    image: veggiePizzaImg,
    available: true,
    isPizza: true,
    heatLevel: 'None',
    featured: true,
  },
  {
    id: 'preview-garlic-knots',
    name: 'Roasted Garlic Herb Bread',
    category: 'sides',
    tags: ['sides', 'vegetarian'],
    description:
      'Warm oven-baked artisan dough brushed with roasted garlic butter, flaky sea salt, and fresh parsley.',
    ingredientsSummary: 'Fresh Dough · Roasted Garlic Butter · Parsley · Tomato Dip',
    basePricePaise: 17900,
    image: chefDoughImg,
    available: true,
    isPizza: false,
    heatLevel: 'None',
    featured: false,
  },
  {
    id: 'preview-blood-orange-fizz',
    name: 'Sparkling Blood Orange Cooler',
    category: 'drinks',
    tags: ['drinks', 'vegetarian'],
    description:
      'Chilled citrus spritz infused with tangy blood orange notes and crushed mint.',
    ingredientsSummary: 'Sparkling Water · Blood Orange · Fresh Mint',
    basePricePaise: 12900,
    image: cheesePullSliceImg,
    available: true,
    isPizza: false,
    heatLevel: 'None',
    featured: false,
  },
  {
    id: 'preview-molten-lava-cake',
    name: 'Molten Dark Chocolate Cake',
    category: 'desserts',
    tags: ['desserts', 'vegetarian'],
    description:
      'Warm dark cocoa cake with a flowing rich bittersweet chocolate center.',
    ingredientsSummary: 'Dark Cocoa · Butter · Warm Chocolate Center',
    basePricePaise: 19900,
    image: brandOvenImg,
    available: false, // Demonstrates honest out-of-stock UI state
    isPizza: false,
    heatLevel: 'None',
    featured: false,
  },
]);

/**
 * Builder ingredients aligned strictly with server/models/Ingredient.js categories:
 * base | sauce | cheese | vegetable | meat
 */
export const PREVIEW_BUILDER_INGREDIENTS = Object.freeze({
  base: [
    {
      id: 'base-sourdough',
      name: 'Artisan Hand-Tossed',
      category: 'base',
      pricePaise: 19900,
      available: true,
      crustTone: '#c9853b',
      rimShade: '#8c4c1b',
      note: 'Airy blistered edge',
    },
    {
      id: 'base-thin-crust',
      name: 'Crispy Thin Crust',
      category: 'base',
      pricePaise: 17900,
      available: true,
      crustTone: '#d49446',
      rimShade: '#9a5820',
      note: 'Light crackling finish',
    },
    {
      id: 'base-pan-gold',
      name: 'Golden Pan Crust',
      category: 'base',
      pricePaise: 21900,
      available: true,
      crustTone: '#b97229',
      rimShade: '#7a4112',
      note: 'Rich caramelized rim',
    },
    {
      id: 'base-whole-wheat',
      name: 'Whole Wheat Dough',
      category: 'base',
      pricePaise: 20900,
      available: true,
      crustTone: '#9e6734',
      rimShade: '#663c18',
      note: 'Nutty whole-grain bake',
    },
    {
      id: 'base-cheese-burst',
      name: 'Cheese-Stuffed Crust',
      category: 'base',
      pricePaise: 25900,
      available: true,
      crustTone: '#dda047',
      rimShade: '#9e5d18',
      note: 'Warm molten filled rim',
    },
  ],
  sauce: [
    {
      id: 'sauce-san-marzano',
      name: 'Classic Crushed Tomato',
      category: 'sauce',
      pricePaise: 3900,
      available: true,
      sauceTint: '#b91c1c',
      sauceDeep: '#7f1111',
      note: 'Bright vine-ripened tomato',
    },
    {
      id: 'sauce-arrabbiata',
      name: 'Fiery Chili Arrabbiata',
      category: 'sauce',
      pricePaise: 4900,
      available: true,
      sauceTint: '#d71920',
      sauceDeep: '#8c0d12',
      note: 'Roasted garlic & chili heat',
    },
    {
      id: 'sauce-smoky-bbq',
      name: 'Smoky Hickory BBQ',
      category: 'sauce',
      pricePaise: 4900,
      available: true,
      sauceTint: '#6f2912',
      sauceDeep: '#3d1408',
      note: 'Sweet-smoky ember glaze',
    },
    {
      id: 'sauce-garlic-alfredo',
      name: 'Roasted Garlic Cream',
      category: 'sauce',
      pricePaise: 5900,
      available: true,
      sauceTint: '#eadcb9',
      sauceDeep: '#c7b286',
      note: 'Velvety roasted garlic base',
    },
    {
      id: 'sauce-basil-pesto',
      name: 'Fresh Basil Pesto',
      category: 'sauce',
      pricePaise: 6900,
      available: true,
      sauceTint: '#2f6c3a',
      sauceDeep: '#1d4524',
      note: 'Crushed basil & olive oil',
    },
  ],
  cheese: [
    {
      id: 'cheese-mozzarella',
      name: 'Fresh Mozzarella',
      category: 'cheese',
      pricePaise: 6900,
      available: true,
      cheeseTint: '#fff2d6',
      cheeseBlister: '#d48d36',
      note: 'Classic creamy stretch',
    },
    {
      id: 'cheese-double-mozz',
      name: 'Double Pull Mozzarella',
      category: 'cheese',
      pricePaise: 10900,
      available: true,
      cheeseTint: '#ffebc2',
      cheeseBlister: '#df9130',
      note: 'Extra generous melt',
    },
    {
      id: 'cheese-smoked-provolone',
      name: 'Smoked Provolone',
      category: 'cheese',
      pricePaise: 9900,
      available: true,
      cheeseTint: '#f6d89c',
      cheeseBlister: '#c97e29',
      note: 'Savory oak-smoked blend',
    },
    {
      id: 'cheese-aged-cheddar',
      name: 'Aged Cheddar Melt',
      category: 'cheese',
      pricePaise: 8900,
      available: true,
      cheeseTint: '#ffbe55',
      cheeseBlister: '#c96f16',
      note: 'Bold golden tang',
    },
  ],
  vegetable: [
    { id: 'veg-basil', name: 'Fresh Basil Leaves', category: 'vegetable', pricePaise: 2900, available: true, sprite: 'basil' },
    { id: 'veg-cherry-tomato', name: 'Blistered Cherry Tomatoes', category: 'vegetable', pricePaise: 3900, available: true, sprite: 'tomato' },
    { id: 'veg-bell-peppers', name: 'Roasted Bell Peppers', category: 'vegetable', pricePaise: 3900, available: true, sprite: 'pepper' },
    { id: 'veg-mushrooms', name: 'Roasted Mushrooms', category: 'vegetable', pricePaise: 4900, available: true, sprite: 'mushroom' },
    { id: 'veg-olives', name: 'Kalamata Black Olives', category: 'vegetable', pricePaise: 4900, available: true, sprite: 'olive' },
    { id: 'veg-jalapeno', name: 'Sliced Jalapeños', category: 'vegetable', pricePaise: 3500, available: true, sprite: 'jalapeno' },
    { id: 'veg-red-onion', name: 'Caramelized Red Onions', category: 'vegetable', pricePaise: 3500, available: true, sprite: 'onion' },
  ],
  meat: [
    { id: 'meat-pepperoni', name: 'Crispy Cupped Pepperoni', category: 'meat', pricePaise: 9900, available: true, sprite: 'pepperoni' },
    { id: 'meat-grilled-chicken', name: 'Flame-Grilled Chicken', category: 'meat', pricePaise: 8900, available: true, sprite: 'chicken' },
    { id: 'meat-peri-chicken', name: 'Peri-Peri Spiced Chicken', category: 'meat', pricePaise: 9500, available: true, sprite: 'peri-chicken' },
    { id: 'meat-smoked-sausage', name: 'Smoked Italian Sausage', category: 'meat', pricePaise: 10900, available: false, sprite: 'sausage' },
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
    label: 'In Kitchen',
    description: 'Hand-stretched, topped fresh to order, and baked hot in the oven.',
  },
  {
    id: 'sent_to_delivery',
    label: 'Out for Delivery',
    description: 'Packed hot in an insulated box and dispatched to your address.',
  },
  {
    id: 'delivered',
    label: 'Delivered',
    description: 'Handed off hot right at your doorstep.',
  },
]);
