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

export const INITIAL_CATEGORIES: Category[] = [
  {
    id: 'cat-phone-accessories',
    nameAr: 'إكسسوارات الهواتف',
    nameEn: 'Phone Accessories',
    slug: 'phone-accessories',
    descriptionAr: 'إكسسوارات الهواتف الذكية والشواحن والكفرات',
    bulkDiscountPercent: 0,
    hidden: false,
  },
  {
    id: 'cat-smart-toys',
    nameAr: 'ألعاب الأطفال الحديثة',
    nameEn: 'Smart Toys & STEM',
    slug: 'smart-toys',
    descriptionAr: 'ألعاب ذكية وتعليمية حديثة للأطفال',
    bulkDiscountPercent: 0,
    hidden: false,
  },
  {
    id: 'cat-luxury-gifts',
    nameAr: 'الهدايا والتحف والزينة',
    nameEn: 'Luxury Gifts & Decor',
    slug: 'luxury-gifts',
    descriptionAr: 'هدايا فاخرة وتحف وديكورات مميزة',
    bulkDiscountPercent: 0,
    hidden: false,
  },
];
export const INITIAL_COUPONS: Coupon[] = [];
export const INITIAL_ORDERS: Order[] = [];
export const INITIAL_PRODUCTS: Product[] = [];

export const INITIAL_MARKETING_SEO: MarketingSeoSettings = {
  metaPixelId: '',
  googleAnalyticsId: '',
  metaTitle: 'المصمم الأقوى | متجر التصميم والإلكترونيات',
  metaDescription: 'متجر المصمم الأقوى للتجارة الإلكترونية',
  metaKeywords: 'المصمم الأقوى, متجر إلكتروني',
  web3FormsAccessKey: '',
  managerEmail: '',
};

export const INITIAL_PAYMENT_GATEWAYS: PaymentGatewaysSettings = {
  moyasar: { enabled: false, publicKey: '', mode: 'sandbox', hasSecret: false, secretSource: 'none' },
  tamara: { enabled: false, publicKey: '', mode: 'sandbox', hasSecret: false, secretSource: 'none' },
  tabby: { enabled: false, publicKey: '', mode: 'sandbox', hasSecret: false, secretSource: 'none' },
  stripe: { enabled: false, publicKey: '', mode: 'sandbox', hasSecret: false, secretSource: 'none' },
  hyperpay: { enabled: false, mode: 'sandbox', hasSecret: false, secretSource: 'none' },
};

export const INITIAL_RETURN_POLICY: ReturnPolicySettings = {
  titleAr: 'سياسة الاستبدال والاسترجاع',
  updatedAt: '2026-12-15',
  contentAr: 'يمكنكم استبدال أو استرجاع المنتجات خلال 14 يوماً من تاريخ الاستلام وفق الشروط المعتمدة.',
};

export const INITIAL_SALLA_SETTINGS: SallaIntegrationSettings = {
  enabled: false,
  clientId: '',
  clientSecret: '',
  accessToken: '',
  webhookSecret: '',
};

export const INITIAL_STORE_SETTINGS: StoreThemeSettings = {
  primaryColor: '#0f766e',
  secondaryColor: '#f97316',
  logoUrl: '',
  themePreset: 'official_green',
  heroImageUrl: '/assets/images/hero_emerald_green_1794905575808.jpg',
  customHeroImages: [],
  heroSlides: [
    {
      id: 'slide-1',
      kind: 'image',
      imageUrl: '/assets/images/hero_emerald_green_1794905575808.jpg',
      badgeAr: 'المصمم الأقوى',
      titleAr: 'تشكيلة مختارة بأعلى جودة',
      subtitleAr: 'تسوق أحدث المنتجات والعروض الحصرية',
      ctaLabelAr: 'تصفح المنتجات',
      actionType: 'catalog',
      active: true,
    },
  ],
  visibility: {
    showQuickFeatureStrip: true,
    quickFeatureItems: {
      flash: true,
      coupon: true,
      wheel: true,
      shipping: true,
      magsafe: true,
      gifts: true,
    },
    showCircularCategories: true,
    showFlashSales: true,
    showNewArrivalsBanner: true,
    showGiftSeasonBanner: true,
    showCatalogSection: true,
    showAmbassadorSection: true,
  },
};
