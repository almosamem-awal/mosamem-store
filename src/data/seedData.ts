import type {
  Category,
  Coupon,
  MarketingSeoSettings,
  Order,
  PaymentGatewaysSettings,
  Product,
  ReturnPolicySettings,
  SallaIntegrationSettings,
  StoreThemeSettings,
} from '../types/store';

export function getFallbackProductArt(categoryId?: string, _seed?: number | string): string {
  const label = encodeURIComponent(categoryId || 'Al-Mosamem');
  return `data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><rect width="600" height="600" fill="%23111827"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="%23f97316" font-family="sans-serif" font-size="28">${label}</text></svg>`;
}

export const INITIAL_CATEGORIES: Category[] = [];
export const INITIAL_COUPONS: Coupon[] = [];
export const INITIAL_ORDERS: Order[] = [];
export const INITIAL_PRODUCTS: Product[] = [];

export const INITIAL_MARKETING_SEO: MarketingSeoSettings = {} as MarketingSeoSettings;
export const INITIAL_PAYMENT_GATEWAYS: PaymentGatewaysSettings = {} as PaymentGatewaysSettings;
export const INITIAL_RETURN_POLICY: ReturnPolicySettings = {} as ReturnPolicySettings;
export const INITIAL_SALLA_SETTINGS: SallaIntegrationSettings = {} as SallaIntegrationSettings;
export const INITIAL_STORE_SETTINGS: StoreThemeSettings = {} as StoreThemeSettings;
