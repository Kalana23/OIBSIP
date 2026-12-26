import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AuthProvider } from '../context/AuthContext';
import { CartProvider } from '../context/CartContext';
import { ToastProvider } from '../context/ToastContext';
import { createAuthClient } from '../services/authClient';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderFutureApp(initialEntries = ['/'], fetchImpl = null) {
  const client = createAuthClient({
    baseUrl: 'http://localhost:5000',
    fetchImpl:
      fetchImpl ||
      vi.fn(async () =>
        jsonResponse(503, {
          success: false,
          code: 'AUTH_DISABLED',
          message: 'Authentication is currently disabled.',
        })
      ),
    locks: null,
    BroadcastChannel: null,
  });

  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <ToastProvider>
        <CartProvider>
          <AuthProvider client={client} skipInitialBootstrap={false}>
            <AppRoutes />
          </AuthProvider>
        </CartProvider>
      </ToastProvider>
    </MemoryRouter>
  );
}

describe('PIZZA RUSH Cinematic Inferno — Storefront, Realistic Pizza Builder, Cart & Preview Flows', () => {
  it('renders seamless cinematic homepage with FIRE. FLAVOUR. RUSH. and zero auth warning pollution', async () => {
    renderFutureApp(['/']);

    expect(
      screen.getByRole('heading', { name: /FIRE\. FLAVOUR\. RUSH\./i })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Your perfect pizza is one bite away\./i)
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Order Now' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Explore Menu' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Build Your Pizza/i }).length).toBeGreaterThan(0);

    // Technical AUTH_DISABLED banner must NOT pollute the public homepage
    expect(screen.queryByText('Sign-In Temporarily Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('Authentication Service Paused')).not.toBeInTheDocument();

    // Honest empty states for offers & reviews (zero fabricated ratings/discounts)
    expect(screen.getByText('Verified Customer Reviews Coming Soon')).toBeInTheDocument();
  });

  it('supports menu search, size selection, quick add to cart, and preview checkout safety', async () => {
    const user = userEvent.setup();
    renderFutureApp(['/menu']);

    expect(screen.getByRole('heading', { name: /Signature Pizzas & Pairings/i })).toBeInTheDocument();

    // Filter by search
    await user.type(screen.getByPlaceholderText(/Search pizzas, toppings, or sides/i), 'Inferno');
    expect(screen.getByText('Inferno Cupped Pepperoni')).toBeInTheDocument();
    expect(screen.queryByText('Smoked BBQ Fire Chicken')).not.toBeInTheDocument();

    // Switch size to Medium on product card, then add to cart -> drawer opens
    await user.click(screen.getByRole('button', { name: 'Medium' }));
    await user.click(screen.getByRole('button', { name: 'Add to Cart' }));
    expect(await screen.findByRole('dialog', { name: /Your Order \(1\)/i })).toBeInTheDocument();
    expect(screen.getAllByText(/Medium \(12"\)/i).length).toBeGreaterThan(0);

    // Navigate to Checkout preview -> real payment button must stay disabled
    await user.click(screen.getByRole('link', { name: 'Proceed to Checkout' }));
    expect(
      await screen.findByRole('heading', { name: /Delivery & Payment Preview/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Checkout Preview — Payment APIs Pending/i })
    ).toBeDisabled();
  });

  it('builds a custom realistic layered pizza, toggles exploded view, and adds to cart', async () => {
    const user = userEvent.setup();
    renderFutureApp(['/build-pizza']);

    expect(screen.getByRole('heading', { name: 'Build Your Own Pizza' })).toBeInTheDocument();

    // Toggle between Assembled and Exploded Layers view
    const explodedBtn = screen.getByRole('button', { name: 'Exploded Layers' });
    await user.click(explodedBtn);
    expect(explodedBtn).toHaveAttribute('aria-pressed', 'true');

    // Toggle topping and add custom pizza to cart
    await user.click(screen.getByRole('button', { name: /Flame-Grilled Chicken/i }));
    await user.click(screen.getByRole('button', { name: 'Add Custom Pizza to Cart' }));

    expect(await screen.findByRole('dialog', { name: /Your Order \(1\)/i })).toBeInTheDocument();
    expect(screen.getByText('Custom Crafted Pizza')).toBeInTheDocument();
  });

  it('renders honest Order Tracking and Offers preview screens without fake live data', async () => {
    const user = userEvent.setup();
    const { unmount } = renderFutureApp(['/track-order']);

    expect(screen.getByRole('heading', { name: 'Track Your Order' })).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText(/Enter order reference/i), 'PR-2026-0001');
    await user.click(screen.getByRole('button', { name: 'Check Status' }));
    expect(
      await screen.findByText('Live Order Tracking Service Not Yet Connected')
    ).toBeInTheDocument();
    unmount();

    renderFutureApp(['/offers']);
    expect(screen.getByRole('heading', { name: 'Offers & Combos' })).toBeInTheDocument();
    expect(screen.getByText(/Transparent Pricing, Zero Fabricated Discounts/i)).toBeInTheDocument();
  });
});
