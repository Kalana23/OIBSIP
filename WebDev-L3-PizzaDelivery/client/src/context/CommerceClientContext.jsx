import { useMemo } from 'react';
import { useAuth } from './useAuth';
import { createCommerceClient } from '../services/commerceClient';
import { defaultRazorpayCheckoutLoader } from '../services/razorpayCheckoutLoader';
import { CommerceClientContext } from './commerceClientContextInstance';

export function CommerceClientProvider({
  client = null,
  razorpayLoader = defaultRazorpayCheckoutLoader,
  children,
}) {
  const { client: authClient } = useAuth();

  const value = useMemo(() => {
    const resolvedClient = client || createCommerceClient(authClient);
    return {
      commerceClient: resolvedClient,
      razorpayLoader,
    };
  }, [client, authClient, razorpayLoader]);

  return (
    <CommerceClientContext.Provider value={value}>
      {children}
    </CommerceClientContext.Provider>
  );
}
