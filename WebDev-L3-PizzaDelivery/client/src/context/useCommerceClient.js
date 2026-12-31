import { useContext } from 'react';
import { CommerceClientContext } from './commerceClientContextInstance';
import { defaultCommerceClient } from '../services/commerceClient';
import { defaultRazorpayCheckoutLoader } from '../services/razorpayCheckoutLoader';

export function useCommerceClient() {
  const ctx = useContext(CommerceClientContext);
  if (!ctx) {
    return {
      commerceClient: defaultCommerceClient,
      razorpayLoader: defaultRazorpayCheckoutLoader,
    };
  }
  return ctx;
}
