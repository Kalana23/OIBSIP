import { useContext } from 'react';
import { CatalogClientContext } from './catalogClientContextInstance';

export function useCatalogClient() {
  return useContext(CatalogClientContext);
}
