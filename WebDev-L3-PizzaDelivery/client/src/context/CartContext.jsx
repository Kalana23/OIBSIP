import { useCallback, useMemo, useState } from 'react';
import { useCatalogClient } from './useCatalogClient';
import { CartContext } from './cartContextInstance';
import { MAX_CART_ITEM_QUANTITY } from '../utils/cartKeys';

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

function isLegacyPreviewEntry(item) {
  if (!item || typeof item !== 'object') return true;
  if (item.isPreviewItem === true || item.isLegacyPreview === true) return true;
  if (item.itemType === 'custom') {
    const sel = item.customSelections;
    if (!sel) return true;
    return !(
      OBJECT_ID_RE.test(String(sel.baseId || '')) &&
      OBJECT_ID_RE.test(String(sel.sauceId || '')) &&
      OBJECT_ID_RE.test(String(sel.cheeseId || ''))
    );
  }
  return !OBJECT_ID_RE.test(String(item.productId || ''));
}

export function CartProvider({ children, initialItems = [] }) {
  const catalogClient = useCatalogClient();
  const [items, setItems] = useState(() =>
    Array.isArray(initialItems)
      ? initialItems.map((entry) => ({
          ...entry,
          isLegacyPreview: isLegacyPreviewEntry(entry),
        }))
      : []
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [updatingKeys, setUpdatingKeys] = useState({});
  const [cartNotice, setCartNotice] = useState('');

  const addItem = useCallback((newItem) => {
    setCartNotice('');
    const legacy = isLegacyPreviewEntry(newItem);
    const normalized = {
      ...newItem,
      isLegacyPreview: legacy,
      currency: newItem.currency || 'INR',
      quantity: Math.max(1, Math.min(MAX_CART_ITEM_QUANTITY, Number(newItem.quantity) || 1)),
    };

    setItems((prev) => {
      const existingIndex = prev.findIndex((item) => item.cartKey === normalized.cartKey);
      if (existingIndex >= 0) {
        return prev.map((item, idx) => {
          if (idx !== existingIndex) return item;
          const cap =
            typeof normalized.maxOrderableQuantity === 'number' &&
            normalized.maxOrderableQuantity > 0
              ? Math.min(MAX_CART_ITEM_QUANTITY, normalized.maxOrderableQuantity)
              : MAX_CART_ITEM_QUANTITY;
          return {
            ...item,
            ...normalized,
            quantity: Math.min(cap, item.quantity + normalized.quantity),
          };
        });
      }
      return [...prev, normalized];
    });
  }, []);

  const removeItem = useCallback((cartKey) => {
    setCartNotice('');
    setItems((prev) => prev.filter((item) => item.cartKey !== cartKey));
  }, []);

  const updateQuantity = useCallback(
    async (cartKey, nextQuantity) => {
      setCartNotice('');
      if (nextQuantity <= 0) {
        setItems((prev) => prev.filter((item) => item.cartKey !== cartKey));
        return { ok: true };
      }

      const target = items.find((i) => i.cartKey === cartKey);
      if (!target) return { ok: false };

      if (target.isLegacyPreview) {
        setCartNotice(
          'Legacy preview items must be removed and reselected from the live menu before updating.'
        );
        return { ok: false };
      }

      const boundedQty = Math.max(1, Math.min(MAX_CART_ITEM_QUANTITY, Math.floor(nextQuantity)));
      setUpdatingKeys((prev) => ({ ...prev, [cartKey]: true }));

      try {
        if (target.itemType === 'custom' && target.customSelections) {
          const quote = await catalogClient.quoteCustomPizza({
            ...target.customSelections,
            quantity: boundedQty,
          });
          setItems((prev) =>
            prev.map((item) =>
              item.cartKey === cartKey
                ? {
                    ...item,
                    quantity: quote.quantity,
                    unitPricePaise: quote.pricing.unitTotal,
                    pricing: quote.pricing,
                    quoteGeneratedAt: quote.generatedAt,
                    quoteStatus: quote.quoteStatus,
                    maxOrderableQuantity: quote.availability.maxOrderableQuantity,
                    repriceError: null,
                  }
                : item
            )
          );
          return { ok: true };
        }

        // Standard catalog item: refresh live product price & availability from GET /api/pizzas/:id
        const detail = await catalogClient.getPizzaById(target.productId);
        const isPizza = Boolean(detail.isPizza || detail.itemKind === 'pizza');
        const matchedSize = isPizza
          ? (detail.sizeOptions || []).find((s) => s.id === target.sizeId)
          : null;

        const isAvail =
          detail.isAvailable && (!isPizza || (matchedSize && matchedSize.isAvailable));
        const liveMax = isPizza && matchedSize
          ? matchedSize.maxOrderableQuantity
          : detail.maxOrderableQuantity;
        const unitPricePaise =
          isPizza && matchedSize ? matchedSize.price : detail.basePrice;

        if (!isAvail || (typeof liveMax === 'number' && boundedQty > liveMax)) {
          const msg = !isAvail
            ? `${target.name} is currently unavailable.`
            : `Only ${liveMax} of ${target.name} currently available.`;
          setCartNotice(msg);
          setItems((prev) =>
            prev.map((item) =>
              item.cartKey === cartKey
                ? {
                    ...item,
                    unitPricePaise,
                    maxOrderableQuantity: liveMax,
                    repriceError: msg,
                  }
                : item
            )
          );
          return { ok: false, message: msg };
        }

        setItems((prev) =>
          prev.map((item) =>
            item.cartKey === cartKey
              ? {
                  ...item,
                  name: detail.name,
                  unitPricePaise,
                  quantity: boundedQty,
                  maxOrderableQuantity: liveMax,
                  inventoryTracked: Boolean(detail.inventoryTracked),
                  repriceError: null,
                }
              : item
          )
        );
        return { ok: true };
      } catch (err) {
        const msg =
          (err && err.message) || 'Unable to verify updated quantity with the server right now.';
        setCartNotice(msg);
        setItems((prev) =>
          prev.map((item) => (item.cartKey === cartKey ? { ...item, repriceError: msg } : item))
        );
        return { ok: false, message: msg };
      } finally {
        setUpdatingKeys((prev) => {
          const next = { ...prev };
          delete next[cartKey];
          return next;
        });
      }
    },
    [items, catalogClient]
  );

  const clearCart = useCallback(() => {
    setCartNotice('');
    setItems([]);
  }, []);

  /**
   * Safely removes only the exact purchased snapshot quantities after server-verified payment,
   * preserving any unrelated items or extra quantities added concurrently.
   */
  const removePurchasedItems = useCallback((purchasedSnapshot = []) => {
    if (!Array.isArray(purchasedSnapshot) || purchasedSnapshot.length === 0) return;
    const qtyByKey = new Map();
    for (const entry of purchasedSnapshot) {
      if (!entry || !entry.cartKey) continue;
      const prev = qtyByKey.get(entry.cartKey) || 0;
      qtyByKey.set(entry.cartKey, prev + (Number(entry.quantity) || 0));
    }
    if (qtyByKey.size === 0) return;

    setCartNotice('');
    setItems((prev) =>
      prev
        .map((item) => {
          const purchasedQty = qtyByKey.get(item.cartKey) || 0;
          if (purchasedQty <= 0) return item;
          const remaining = (Number(item.quantity) || 0) - purchasedQty;
          if (remaining <= 0) return null;
          return { ...item, quantity: remaining };
        })
        .filter(Boolean)
    );
  }, []);

  const itemCount = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items]
  );

  const subtotalPaise = useMemo(
    () =>
      items.reduce(
        (sum, item) => sum + (Number(item.unitPricePaise) || 0) * (Number(item.quantity) || 0),
        0
      ),
    [items]
  );

  // Honest subtotal: zero invented delivery fees, taxes, or discounts in Phase 04.
  const deliveryFeePaise = 0;
  const totalPaise = subtotalPaise;
  const hasLegacyPreviewItems = useMemo(
    () => items.some((item) => item.isLegacyPreview),
    [items]
  );

  const value = useMemo(
    () => ({
      items,
      itemCount,
      subtotalPaise,
      deliveryFeePaise,
      totalPaise,
      hasLegacyPreviewItems,
      updatingKeys,
      cartNotice,
      clearCartNotice: () => setCartNotice(''),
      drawerOpen,
      openDrawer: () => setDrawerOpen(true),
      closeDrawer: () => setDrawerOpen(false),
      addItem,
      updateQuantity,
      removeItem,
      removePurchasedItems,
      clearCart,
    }),
    [
      items,
      itemCount,
      subtotalPaise,
      deliveryFeePaise,
      totalPaise,
      hasLegacyPreviewItems,
      updatingKeys,
      cartNotice,
      drawerOpen,
      addItem,
      updateQuantity,
      removeItem,
      removePurchasedItems,
      clearCart,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}
