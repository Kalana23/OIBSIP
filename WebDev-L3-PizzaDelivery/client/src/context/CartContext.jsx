import { useCallback, useMemo, useState } from 'react';
import { PREVIEW_DELIVERY_FEE_PAISE } from '../data/previewCatalog';
import { CartContext } from './cartContextInstance';

export function CartProvider({ children }) {
  const [items, setItems] = useState([]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const addItem = useCallback((newItem) => {
    setItems((prev) => {
      const existingIndex = prev.findIndex((item) => item.cartKey === newItem.cartKey);
      if (existingIndex >= 0) {
        return prev.map((item, idx) =>
          idx === existingIndex
            ? { ...item, quantity: Math.min(20, item.quantity + (newItem.quantity || 1)) }
            : item
        );
      }
      return [...prev, { ...newItem, quantity: Math.max(1, newItem.quantity || 1) }];
    });
  }, []);

  const updateQuantity = useCallback((cartKey, nextQuantity) => {
    setItems((prev) => {
      if (nextQuantity <= 0) {
        return prev.filter((item) => item.cartKey !== cartKey);
      }
      return prev.map((item) =>
        item.cartKey === cartKey ? { ...item, quantity: Math.min(20, nextQuantity) } : item
      );
    });
  }, []);

  const removeItem = useCallback((cartKey) => {
    setItems((prev) => prev.filter((item) => item.cartKey !== cartKey));
  }, []);

  const clearCart = useCallback(() => {
    setItems([]);
  }, []);

  const itemCount = useMemo(
    () => items.reduce((sum, item) => sum + item.quantity, 0),
    [items]
  );

  const subtotalPaise = useMemo(
    () => items.reduce((sum, item) => sum + item.unitPricePaise * item.quantity, 0),
    [items]
  );

  const deliveryFeePaise = items.length > 0 ? PREVIEW_DELIVERY_FEE_PAISE : 0;
  const totalPaise = subtotalPaise + deliveryFeePaise;

  const value = useMemo(
    () => ({
      items,
      itemCount,
      subtotalPaise,
      deliveryFeePaise,
      totalPaise,
      drawerOpen,
      openDrawer: () => setDrawerOpen(true),
      closeDrawer: () => setDrawerOpen(false),
      addItem,
      updateQuantity,
      removeItem,
      clearCart,
    }),
    [
      items,
      itemCount,
      subtotalPaise,
      deliveryFeePaise,
      totalPaise,
      drawerOpen,
      addItem,
      updateQuantity,
      removeItem,
      clearCart,
    ]
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}
