import { createContext } from 'react';
import { defaultCatalogClient } from '../services/catalogClient';

export const CatalogClientContext = createContext(defaultCatalogClient);
