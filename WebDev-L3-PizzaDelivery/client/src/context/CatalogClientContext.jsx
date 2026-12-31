import { defaultCatalogClient } from '../services/catalogClient';
import { CatalogClientContext } from './catalogClientContextInstance';

export function CatalogClientProvider({ client = defaultCatalogClient, children }) {
  return (
    <CatalogClientContext.Provider value={client}>
      {children}
    </CatalogClientContext.Provider>
  );
}
