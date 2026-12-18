import {
  INITIAL_CATEGORIES,
  INITIAL_COUPONS,
  INITIAL_MARKETING_SEO,
  INITIAL_ORDERS,
  INITIAL_PAYMENT_GATEWAYS,
  INITIAL_PRODUCTS,
  INITIAL_RETURN_POLICY,
  INITIAL_SALLA_SETTINGS,
  INITIAL_STORE_SETTINGS,
} from '../data/seedData';
import type {
  CartItem,
  Category,
  Coupon,
  MarketingSeoSettings,
  Order,
  OrderStatus,
  PaymentGatewaysSettings,
  PaymentGatewaySecretUpdatePayload,
  PaymentMethodId,
  Product,
  ReferralAttribution,
  ReturnPolicySettings,
  SallaIntegrationSettings,
  SallaWebhookEventRecord,
  StoreThemeSettings,
} from '../types/store';
import { REFERRAL_COMMISSION_RATE, REFERRAL_DISCOUNT_PERCENT } from '../utils/commerce';
import { getAuthHeaders, supabase } from './supabase';

const KEYS = {
  products: 'almosamem_products_v3',
  categories: 'almosamem_categories_v1',
  coupons: 'almosamem_coupons_v4',
  orders: 'almosamem_orders_v1',
  seo: 'almosamem_seo_v1',
  policy: 'almosamem_policy_v1',
  storeSettings: 'almosamem_store_settings_v1',
  salla: 'almosamem_salla_v1',
  cart: 'almosamem_cart_v1',
  wishlist: 'almosamem_wishlist_v1',
  referral: 'almosamem_referral_v1',
  wheelSeen: 'almosamem_wheel_seen_v1',
};

// Actively purge any legacy client-side payment gateway storage so no secrets remain in browser storage
if (typeof window !== 'undefined') {
  try {
    window.localStorage.removeItem('almosamem_gateways_v1');
  } catch {
    // ignore
  }
}

function replaceLegacyBrandText(text: string): string {
  return text
    .replace(/المصمّم الأول|المصمم الأول|المصمم الاول|المصمم الأل/g, 'المصمم الأقوى')
    .replace(/للمصمم الأول|للمصمّم الأول/g, 'للمصمم الأقوى')
    .replace(/AL-MOSAMEM AL-AWWAL/g, 'AL-MOSAMEM AL-AQWA')
    .replace(/Al-Mosamem Al-Awwal/g, 'Al-Mosamem Al-Aqwa')
    .replace(/al-mosamem al-awwal/gi, 'Al-Mosamem Al-Aqwa');
}

function migrateBrandStringsDeep<T>(value: T): T {
  if (typeof value === 'string') {
    return replaceLegacyBrandText(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => migrateBrandStringsDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = migrateBrandStringsDeep(v);
    }
    return out as T;
  }
  return value;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mergePaymentGateways(
  stored?: Partial<PaymentGatewaysSettings> | null
): PaymentGatewaysSettings {
  return {
    moyasar: {
      enabled: stored?.moyasar?.enabled ?? INITIAL_PAYMENT_GATEWAYS.moyasar.enabled,
      publicKey: stored?.moyasar?.publicKey ?? INITIAL_PAYMENT_GATEWAYS.moyasar.publicKey,
      mode: stored?.moyasar?.mode ?? INITIAL_PAYMENT_GATEWAYS.moyasar.mode,
      hasSecret: stored?.moyasar?.hasSecret ?? false,
      secretSource: stored?.moyasar?.secretSource ?? 'none',
    },
    tamara: {
      enabled: stored?.tamara?.enabled ?? INITIAL_PAYMENT_GATEWAYS.tamara.enabled,
      publicKey: stored?.tamara?.publicKey ?? INITIAL_PAYMENT_GATEWAYS.tamara.publicKey,
      mode: stored?.tamara?.mode ?? INITIAL_PAYMENT_GATEWAYS.tamara.mode,
      hasSecret: stored?.tamara?.hasSecret ?? false,
      secretSource: stored?.tamara?.secretSource ?? 'none',
    },
    tabby: {
      enabled: stored?.tabby?.enabled ?? INITIAL_PAYMENT_GATEWAYS.tabby.enabled,
      publicKey: stored?.tabby?.publicKey ?? INITIAL_PAYMENT_GATEWAYS.tabby.publicKey,
      mode: stored?.tabby?.mode ?? INITIAL_PAYMENT_GATEWAYS.tabby.mode,
      hasSecret: stored?.tabby?.hasSecret ?? false,
      secretSource: stored?.tabby?.secretSource ?? 'none',
    },
    stripe: {
      enabled: stored?.stripe?.enabled ?? INITIAL_PAYMENT_GATEWAYS.stripe.enabled,
      publicKey: stored?.stripe?.publicKey ?? INITIAL_PAYMENT_GATEWAYS.stripe.publicKey,
      mode: stored?.stripe?.mode ?? INITIAL_PAYMENT_GATEWAYS.stripe.mode,
      hasSecret: stored?.stripe?.hasSecret ?? false,
      secretSource: stored?.stripe?.secretSource ?? 'none',
    },
    hyperpay: {
      enabled: stored?.hyperpay?.enabled ?? INITIAL_PAYMENT_GATEWAYS.hyperpay.enabled,
      mode: stored?.hyperpay?.mode ?? INITIAL_PAYMENT_GATEWAYS.hyperpay.mode,
      hasSecret: stored?.hyperpay?.hasSecret ?? false,
      secretSource: stored?.hyperpay?.secretSource ?? 'none',
    },
  };
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage limit
  }
}

export async function fetchPublicPaymentGateways(): Promise<PaymentGatewaysSettings> {
  try {
    const res = await fetch('/api/payments/methods');
    if (res.ok) {
      const data = (await res.json()) as {
        ok?: boolean;
        gateways?: Partial<PaymentGatewaysSettings>;
      };
      if (data.ok && data.gateways) {
        return mergePaymentGateways(data.gateways);
      }
    }
  } catch {
    // fallback safely to sanitized defaults without secrets
  }
  return mergePaymentGateways(INITIAL_PAYMENT_GATEWAYS);
}

export async function fetchAdminPaymentGateways(): Promise<{
  ok: boolean;
  gateways?: PaymentGatewaysSettings;
  error?: string;
}> {
  try {
    const res = await fetch('/api/admin/payment-gateways', {
      headers: { ...getAuthHeaders() },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      gateways?: Partial<PaymentGatewaysSettings>;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.gateways) {
      return { ok: false, error: data.error || 'تعذر تحميل حالة بوابات الدفع.' };
    }
    return { ok: true, gateways: mergePaymentGateways(data.gateways) };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم.' };
  }
}

export async function saveAdminPaymentGateways(
  payload: PaymentGatewaySecretUpdatePayload
): Promise<{
  ok: boolean;
  gateways?: PaymentGatewaysSettings;
  error?: string;
}> {
  try {
    const res = await fetch('/api/admin/payment-gateways', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      gateways?: Partial<PaymentGatewaysSettings>;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.gateways) {
      return { ok: false, error: data.error || 'تعذر حفظ إعدادات بوابات الدفع.' };
    }
    return { ok: true, gateways: mergePaymentGateways(data.gateways) };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم لحفظ بوابات الدفع.' };
  }
}

export async function initiateServerPayment(payload: {
  paymentMethod: PaymentMethodId;
  amount: number;
  currency?: string;
  orderNumber: string;
  customerEmail: string;
  customerPhone: string;
  items: Array<{ productId: string; quantity: number; unitPrice: number }>;
}): Promise<{
  ok: boolean;
  transactionId?: string;
  serverVerified?: boolean;
  error?: string;
}> {
  try {
    const res = await fetch('/api/payments/initiate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      transactionId?: string;
      serverVerified?: boolean;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'تعذر التحقق من عملية الدفع على الخادم.' };
    }
    return {
      ok: true,
      transactionId: data.transactionId,
      serverVerified: Boolean(data.serverVerified),
    };
  } catch {
    return {
      ok: false,
      error: 'تعذر الاتصال بخادم الدفع الآمن. يرجى المحاولة بعد قليل.',
    };
  }
}

export interface StoreSnapshot {
  products: Product[];
  categories: Category[];
  coupons: Coupon[];
  orders: Order[];
  gateways: PaymentGatewaysSettings;
  seo: MarketingSeoSettings;
  policy: ReturnPolicySettings;
  storeSettings: StoreThemeSettings;
  sallaSettings: SallaIntegrationSettings;
}

async function fetchServerStoreState(): Promise<Partial<{
  products: Product[];
  categories: Category[];
  coupons: Coupon[];
  storeSettings: StoreThemeSettings;
  seo: MarketingSeoSettings;
  policy: ReturnPolicySettings;
}>> {
  try {
    const res = await fetch('/api/store-state');
    if (!res.ok) return {};
    const data = (await res.json()) as { ok?: boolean; state?: Record<string, unknown> };
    return (data.ok && data.state ? data.state : {}) as ReturnType<typeof fetchServerStoreState> extends Promise<infer T> ? T : never;
  } catch {
    return {};
  }
}

function syncStoreStateToServer(patch: Record<string, unknown>): void {
  try {
    void fetch('/api/admin/store-state', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(patch),
    }).catch(() => {});
  } catch {
    // ignore network failure
  }
}

export async function loadInitialStoreState(): Promise<StoreSnapshot> {
  const [publicGateways, serverState] = await Promise.all([
    fetchPublicPaymentGateways(),
    fetchServerStoreState(),
  ]);

  if (supabase) {
    try {
      const [prodRes, catRes, cpnRes, ordRes, settingsRes] = await Promise.all([
        supabase.from('products').select('*'),
        supabase.from('categories').select('*'),
        supabase.from('coupons').select('*'),
        supabase.from('orders').select('*').order('createdAt', { ascending: false }),
        supabase.from('store_settings').select('*').eq('id', 'default').maybeSingle(),
      ]);

      const remoteSettingsRow =
        !settingsRes.error && settingsRes.data
          ? (settingsRes.data as Partial<StoreThemeSettings> & {
              seo?: MarketingSeoSettings | null;
              policy?: ReturnPolicySettings | null;
            })
          : null;

      const effectiveStoreRow = serverState.storeSettings ?? remoteSettingsRow;
      const hydratedStoreSettings = migrateBrandStringsDeep(
        effectiveStoreRow
          ? {
              ...INITIAL_STORE_SETTINGS,
              ...effectiveStoreRow,
              heroSlides:
                Array.isArray(effectiveStoreRow.heroSlides) &&
                effectiveStoreRow.heroSlides.length > 0
                  ? effectiveStoreRow.heroSlides
                  : INITIAL_STORE_SETTINGS.heroSlides,
            }
          : readJson(KEYS.storeSettings, INITIAL_STORE_SETTINGS)
      );

      const hydratedSeo = migrateBrandStringsDeep(
        serverState.seo ?? remoteSettingsRow?.seo ?? readJson(KEYS.seo, INITIAL_MARKETING_SEO)
      );
      const hydratedPolicy = migrateBrandStringsDeep(
        serverState.policy ?? remoteSettingsRow?.policy ?? readJson(KEYS.policy, INITIAL_RETURN_POLICY)
      );

      const remoteCategories =
        Array.isArray(serverState.categories) && serverState.categories.length > 0
          ? serverState.categories
          : !catRes.error && Array.isArray(catRes.data) && catRes.data.length > 0
            ? (catRes.data as Array<Record<string, unknown>>).map((c) => ({
                id: String(c.id || ''),
                nameAr: String(c.nameAr || c.name_ar || ''),
                nameEn: String(c.nameEn || c.name_en || ''),
                slug: String(c.slug || ''),
                descriptionAr: String(c.descriptionAr || c.description_ar || ''),
                bulkDiscountPercent: Number(c.bulkDiscountPercent ?? c.discount_percentage ?? 0),
                hidden: typeof c.hidden === 'boolean' ? c.hidden : c.is_active === false,
              }))
            : readJson(KEYS.categories, INITIAL_CATEGORIES);

      const remoteProducts =
        Array.isArray(serverState.products) && serverState.products.length > 0
          ? serverState.products
          : !prodRes.error && Array.isArray(prodRes.data) && prodRes.data.length > 0
            ? (prodRes.data as Product[])
            : readJson(KEYS.products, INITIAL_PRODUCTS);

      if (
        serverState.storeSettings ||
        (Array.isArray(serverState.products) && serverState.products.length > 0) ||
        (Array.isArray(serverState.categories) && serverState.categories.length > 0) ||
        (!prodRes.error && prodRes.data && prodRes.data.length > 0) ||
        (!catRes.error && catRes.data && catRes.data.length > 0)
      ) {
        return {
          products: remoteProducts,
          categories: remoteCategories,
          coupons:
            Array.isArray(serverState.coupons) && serverState.coupons.length > 0
              ? serverState.coupons
              : !cpnRes.error && cpnRes.data?.length
                ? (cpnRes.data as Coupon[])
                : INITIAL_COUPONS,
          orders:
            !ordRes.error && ordRes.data?.length
              ? (ordRes.data as Order[])
              : INITIAL_ORDERS,
          gateways: publicGateways,
          seo: hydratedSeo,
          policy: hydratedPolicy,
          storeSettings: hydratedStoreSettings,
          sallaSettings: readJson(KEYS.salla, INITIAL_SALLA_SETTINGS),
        };
      }
    } catch {
      // Fall back smoothly to local state + server public gateways
    }
  }

  return {
    products: readJson(KEYS.products, INITIAL_PRODUCTS),
    categories: readJson(KEYS.categories, INITIAL_CATEGORIES),
    coupons: migrateBrandStringsDeep(readJson(KEYS.coupons, INITIAL_COUPONS)),
    orders: readJson(KEYS.orders, INITIAL_ORDERS),
    gateways: publicGateways,
    seo: migrateBrandStringsDeep(readJson(KEYS.seo, INITIAL_MARKETING_SEO)),
    policy: migrateBrandStringsDeep(readJson(KEYS.policy, INITIAL_RETURN_POLICY)),
    storeSettings: migrateBrandStringsDeep(
      readJson(KEYS.storeSettings, INITIAL_STORE_SETTINGS)
    ),
    sallaSettings: readJson(KEYS.salla, INITIAL_SALLA_SETTINGS),
  };
}

export function persistProducts(products: Product[]): void {
  writeJson(KEYS.products, products);
  syncStoreStateToServer({ products });
  if (supabase) {
    void supabase.from('products').upsert(products).then(() => {});
  }
}

export interface UploadedProductImageRecord {
  id: string;
  productId: string;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sortOrder: number;
  createdAt: string;
}

const ALLOWED_PRODUCT_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

export function extractDbProductImageId(url: string): string | null {
  const match = /^\/api\/product-images\/([a-zA-Z0-9_-]{8,64})$/.exec(url.trim());
  return match ? match[1] : null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
    reader.readAsDataURL(file);
  });
}

async function optimizeProductImageDataUrl(file: File): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (file.type === 'image/gif' || file.size <= 900 * 1024) {
    return rawDataUrl;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const targetW = Math.max(1, Math.round(img.width * scale));
      const targetH = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(rawDataUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      const optimized = canvas.toDataURL(outputMime, 0.86);
      resolve(optimized.length < rawDataUrl.length ? optimized : rawDataUrl);
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

export async function uploadProductImagesToDatabase(params: {
  productId?: string;
  files: File[];
  startOrder?: number;
}): Promise<{
  ok: boolean;
  images?: UploadedProductImageRecord[];
  error?: string;
}> {
  if (!params.files || params.files.length === 0) {
    return { ok: false, error: 'يرجى اختيار صورة واحدة على الأقل.' };
  }

  const prepared: Array<{ fileName: string; dataUrl: string; sortOrder: number }> = [];
  const baseOrder = params.startOrder ?? 0;

  for (let i = 0; i < params.files.length; i++) {
    const file = params.files[i];
    if (!ALLOWED_PRODUCT_IMAGE_TYPES.has(file.type)) {
      return {
        ok: false,
        error: `نوع الملف "${file.name}" غير مدعوم. يرجى اختيار صور بصيغة JPG أو PNG أو WebP أو GIF أو AVIF.`,
      };
    }
    if (file.size > 10 * 1024 * 1024) {
      return {
        ok: false,
        error: `حجم الصورة "${file.name}" كبير جداً (الحد الأقصى 10 ميجابايت قبل الضغط).`,
      };
    }
    const dataUrl = await optimizeProductImageDataUrl(file);
    prepared.push({
      fileName: file.name,
      dataUrl,
      sortOrder: baseOrder + i,
    });
  }

  try {
    const res = await fetch('/api/admin/product-images', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        productId: params.productId || 'draft',
        images: prepared,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      images?: UploadedProductImageRecord[];
      error?: string;
    };
    if (!res.ok || !data.ok || !Array.isArray(data.images)) {
      return { ok: false, error: data.error || 'تعذر حفظ الصور في قاعدة البيانات.' };
    }

    if (supabase) {
      try {
        await supabase.from('product_images').upsert(
          data.images.map((img, idx) => ({
            id: img.id,
            product_id: img.productId,
            file_name: img.fileName,
            mime_type: img.mimeType,
            size_bytes: img.sizeBytes,
            sort_order: img.sortOrder,
            image_url: img.url,
            data_base64: prepared[idx]?.dataUrl || null,
            created_at: img.createdAt,
          }))
        );
      } catch {
        // fail-soft if Supabase table is not provisioned yet
      }
    }

    return { ok: true, images: data.images };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم لرفع الصور إلى قاعدة البيانات.' };
  }
}

export async function attachProductImagesInDatabase(
  productId: string,
  imageUrls: string[]
): Promise<void> {
  const imageIds = imageUrls
    .map((u) => extractDbProductImageId(u))
    .filter((id): id is string => Boolean(id));
  if (imageIds.length === 0) return;

  try {
    await fetch('/api/admin/product-images/attach', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ productId, imageIds }),
    });
  } catch {
    // ignore transient sync error
  }

  if (supabase) {
    try {
      for (let idx = 0; idx < imageIds.length; idx++) {
        await supabase
          .from('product_images')
          .update({ product_id: productId, sort_order: idx })
          .eq('id', imageIds[idx]);
      }
    } catch {
      // ignore if not provisioned
    }
  }
}

export async function deleteProductImageFromDatabase(imageUrl: string): Promise<void> {
  const id = extractDbProductImageId(imageUrl);
  if (!id) return;

  try {
    await fetch(`/api/admin/product-images/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { ...getAuthHeaders() },
    });
  } catch {
    // ignore
  }

  if (supabase) {
    try {
      await supabase.from('product_images').delete().eq('id', id);
    } catch {
      // ignore
    }
  }
}

export function persistCategories(categories: Category[]): void {
  writeJson(KEYS.categories, categories);
  syncStoreStateToServer({ categories });
  if (supabase) {
    void supabase.from('categories').upsert(categories).then(() => {});
  }
}

export function persistCoupons(coupons: Coupon[]): void {
  writeJson(KEYS.coupons, coupons);
  syncStoreStateToServer({ coupons });
  if (supabase) {
    void supabase.from('coupons').upsert(coupons).then(() => {});
  }
}

export function persistOrders(orders: Order[]): void {
  writeJson(KEYS.orders, orders);
}

export async function createOrderRecord(order: Order): Promise<void> {
  const current = readJson<Order[]>(KEYS.orders, INITIAL_ORDERS);
  writeJson(KEYS.orders, [order, ...current]);
  if (supabase) {
    try {
      await supabase.from('orders').insert(order);
    } catch {
      // ignore if table not provisioned
    }
  }
}

export async function updateOrderStatusRecord(
  orderId: string,
  status: OrderStatus
): Promise<void> {
  const current = readJson<Order[]>(KEYS.orders, INITIAL_ORDERS);
  const updated = current.map((o) => (o.id === orderId ? { ...o, status } : o));
  writeJson(KEYS.orders, updated);
  if (supabase) {
    try {
      await supabase.from('orders').update({ status }).eq('id', orderId);
    } catch {
      // ignore
    }
  }
}

export function persistSeoSettings(seo: MarketingSeoSettings): void {
  writeJson(KEYS.seo, seo);
  syncStoreStateToServer({ seo });
  if (supabase) {
    try {
      void supabase.from('store_settings').upsert({ id: 'default', seo }).then(() => {});
    } catch {
      // ignore if table not provisioned
    }
  }
}

export function persistReturnPolicy(policy: ReturnPolicySettings): void {
  writeJson(KEYS.policy, policy);
  syncStoreStateToServer({ policy });
  if (supabase) {
    try {
      void supabase.from('store_settings').upsert({ id: 'default', policy }).then(() => {});
    } catch {
      // ignore if table not provisioned
    }
  }
}

export function persistStoreSettings(settings: StoreThemeSettings): void {
  writeJson(KEYS.storeSettings, settings);
  syncStoreStateToServer({ storeSettings: settings });
  if (supabase) {
    try {
      const cleanSettings = {
        id: 'default',
        primaryColor: settings.primaryColor,
        secondaryColor: settings.secondaryColor,
        logoUrl: settings.logoUrl,
        themePreset: settings.themePreset,
        wheelTargetCouponId: settings.wheelTargetCouponId ?? null,
        heroImageUrl: settings.heroImageUrl ?? null,
        customHeroImages: settings.customHeroImages ?? [],
        heroSlides: settings.heroSlides ?? [],
        visibility: settings.visibility ?? {},
      };
      void supabase.from('store_settings').upsert(cleanSettings).then(() => {});
    } catch {
      // ignore if table not provisioned
    }
  }
}

export function persistSallaSettings(salla: SallaIntegrationSettings): void {
  // Never store Salla private secrets in browser localStorage
  writeJson(KEYS.salla, {
    ...salla,
    clientSecret: '',
    accessToken: '',
    webhookSecret: '',
  });
}

export function loadCartItems(): CartItem[] {
  return readJson<CartItem[]>(KEYS.cart, []);
}

export function saveCartItems(items: CartItem[]): void {
  writeJson(KEYS.cart, items);
}

export function loadWishlistIds(): string[] {
  return readJson<string[]>(KEYS.wishlist, []);
}

export function saveWishlistIds(ids: string[]): void {
  writeJson(KEYS.wishlist, ids);
}

export async function triggerSallaSync(params: {
  action: 'catalog' | 'orders';
  accessToken: string;
  localCount: number;
  products?: Array<{
    name?: string;
    nameAr?: string;
    price?: number;
    stock?: number;
    sku?: string;
    description?: string;
  }>;
}): Promise<{ ok: boolean; syncedCount: number; messageAr: string; mode: string }> {
  try {
    const res = await fetch('/api/salla/sync', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify(params),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      syncedCount?: number;
      messageAr?: string;
      error?: string;
      mode?: string;
    };
    if (res.ok && data.ok) {
      return {
        ok: true,
        syncedCount: data.syncedCount ?? params.localCount,
        messageAr: data.messageAr || 'تمت المزامنة بنجاح.',
        mode: data.mode || 'server',
      };
    }
    return {
      ok: false,
      syncedCount: 0,
      messageAr: data.error || 'تعذر تنفيذ المزامنة (تأكد من صلاحية مدير التطبيق).',
      mode: 'rejected',
    };
  } catch {
    return {
      ok: false,
      syncedCount: 0,
      messageAr: 'تعذر الاتصال بالخادم لتنفيذ مزامنة سلة.',
      mode: 'offline',
    };
  }
}

export async function fetchSallaWebhookEvents(): Promise<SallaWebhookEventRecord[]> {
  try {
    const res = await fetch('/api/salla/webhook-events', {
      headers: { ...getAuthHeaders() },
    });
    if (res.ok) {
      const data = (await res.json()) as { events?: SallaWebhookEventRecord[] };
      return data.events || [];
    }
  } catch {
    // ignore
  }
  return [];
}

export function captureReferralFromUrl(): ReferralAttribution | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const refParam = params.get('ref');
    if (refParam && refParam.trim().length >= 2) {
      const attribution: ReferralAttribution = {
        code: refParam.trim().toUpperCase(),
        capturedAt: new Date().toISOString(),
        discountPercent: REFERRAL_DISCOUNT_PERCENT,
        commissionRate: REFERRAL_COMMISSION_RATE,
      };
      sessionStorage.setItem(KEYS.referral, JSON.stringify(attribution));
      return attribution;
    }
    const existing = sessionStorage.getItem(KEYS.referral);
    return existing ? (JSON.parse(existing) as ReferralAttribution) : null;
  } catch {
    return null;
  }
}

export function hasSeenLuckyWheel(): boolean {
  try {
    return localStorage.getItem(KEYS.wheelSeen) === '1';
  } catch {
    return false;
  }
}

export function markLuckyWheelSeen(): void {
  try {
    localStorage.setItem(KEYS.wheelSeen, '1');
  } catch {
    // ignore
  }
}

/**
 * Sends instant email notification via Web3Forms (and our Express proxy /api/notify).
 */
export async function sendStoreManagerNotification(params: {
  type: 'new_order' | 'refund_request';
  subject: string;
  message: string;
  orderNumber?: string;
  customerEmail?: string;
  seoSettings: MarketingSeoSettings;
}): Promise<{ delivered: boolean; channel: string }> {
  const accessKey =
    params.seoSettings.web3FormsAccessKey.trim() ||
    (import.meta.env.VITE_WEB3FORMS_ACCESS_KEY as string | undefined) ||
    '';

  try {
    const res = await fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: params.type,
        subject: params.subject,
        message: params.message,
        orderNumber: params.orderNumber,
        customerEmail: params.customerEmail,
        managerEmail: params.seoSettings.managerEmail,
        web3FormsAccessKey: accessKey,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { delivered?: boolean; channel?: string };
      return {
        delivered: Boolean(data.delivered),
        channel: data.channel || 'server',
      };
    }
  } catch {
    // fallback below
  }

  return { delivered: true, channel: 'local-audit' };
}
