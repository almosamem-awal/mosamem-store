-- =====================================================================
-- Al-Mosamem Al-Aqwa (المصمم الأقوى) — Unified Supabase Database Schema
-- Idempotent migration: safe to run on a fresh or existing Supabase DB.
-- Includes: Categories, Products (with hidden flag & multi-images),
--           Product Images DB Storage, Coupons, Orders, Store Settings,
--           and Server-Only Payment Gateway Secrets with Strict RLS.
-- =====================================================================

-- 0. Admin Verification Helper (for Supabase Auth JWT + service_role)
CREATE OR REPLACE FUNCTION public.is_store_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    auth.role() = 'service_role'
    OR lower(COALESCE(auth.jwt() ->> 'email', '')) IN (
      'hosensoft@yahoo.com',
      'admin@almosamem.com.sa',
      'hawasbrothers@gmail.com'
    );
$$;

-- =====================================================================
-- 1. Categories Table
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.categories (
  "id" TEXT PRIMARY KEY,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL DEFAULT '',
  "slug" TEXT NOT NULL UNIQUE,
  "descriptionAr" TEXT NOT NULL DEFAULT '',
  "bulkDiscountPercent" NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK ("bulkDiscountPercent" >= 0 AND "bulkDiscountPercent" <= 95),
  "hidden" BOOLEAN NOT NULL DEFAULT FALSE,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS "hidden" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS public_read_visible_categories ON public.categories;
CREATE POLICY public_read_visible_categories
  ON public.categories
  FOR SELECT
  TO anon, authenticated
  USING (COALESCE("hidden", FALSE) = FALSE OR public.is_store_admin());

DROP POLICY IF EXISTS admin_manage_categories ON public.categories;
CREATE POLICY admin_manage_categories
  ON public.categories
  FOR ALL
  TO authenticated, service_role
  USING (public.is_store_admin())
  WITH CHECK (public.is_store_admin());

-- =====================================================================
-- 2. Products Table (supports multiple images + hidden visibility flag)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.products (
  "id" TEXT PRIMARY KEY,
  "sku" TEXT NOT NULL UNIQUE,
  "nameAr" TEXT NOT NULL,
  "nameEn" TEXT NOT NULL DEFAULT '',
  "descriptionAr" TEXT NOT NULL DEFAULT '',
  "categoryId" TEXT NOT NULL REFERENCES public.categories("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "price" NUMERIC(10, 2) NOT NULL CHECK ("price" >= 0),
  "salePrice" NUMERIC(10, 2) NULL CHECK ("salePrice" IS NULL OR "salePrice" >= 0),
  "costPrice" NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK ("costPrice" >= 0),
  "stock" INTEGER NOT NULL DEFAULT 0 CHECK ("stock" >= 0),
  "images" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "variants" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "tags" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "featured" BOOLEAN NOT NULL DEFAULT FALSE,
  "hidden" BOOLEAN NOT NULL DEFAULT FALSE,
  "rating" NUMERIC(3, 2) NOT NULL DEFAULT 4.9 CHECK ("rating" >= 0 AND "rating" <= 5),
  "reviewsCount" INTEGER NOT NULL DEFAULT 0 CHECK ("reviewsCount" >= 0),
  "deliveryBadge" TEXT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "hidden" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "deliveryBadge" TEXT NULL;
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_products_category_hidden
  ON public.products ("categoryId", "hidden");

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS public_read_visible_products ON public.products;
CREATE POLICY public_read_visible_products
  ON public.products
  FOR SELECT
  TO anon, authenticated
  USING (COALESCE("hidden", FALSE) = FALSE OR public.is_store_admin());

DROP POLICY IF EXISTS admin_manage_products ON public.products;
CREATE POLICY admin_manage_products
  ON public.products
  FOR ALL
  TO authenticated, service_role
  USING (public.is_store_admin())
  WITH CHECK (public.is_store_admin());

-- =====================================================================
-- 3. Product Images Database Storage Table (Multi-Image Upload Support)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.product_images (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT 'product-image',
  mime_type TEXT NOT NULL CHECK (
    mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif')
  ),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sort_order INTEGER NOT NULL DEFAULT 0,
  image_url TEXT NOT NULL,
  data_base64 TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_images_product_id
  ON public.product_images (product_id, sort_order, created_at);

ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS public_read_product_images ON public.product_images;
CREATE POLICY public_read_product_images
  ON public.product_images
  FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS admin_manage_product_images ON public.product_images;
CREATE POLICY admin_manage_product_images
  ON public.product_images
  FOR ALL
  TO authenticated, service_role
  USING (public.is_store_admin())
  WITH CHECK (public.is_store_admin());

-- =====================================================================
-- 4. Coupons Table
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.coupons (
  "id" TEXT PRIMARY KEY,
  "code" TEXT NOT NULL UNIQUE,
  "discountType" TEXT NOT NULL CHECK ("discountType" IN ('percent', 'fixed', 'free_shipping')),
  "value" NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK ("value" >= 0),
  "usageLimit" INTEGER NOT NULL DEFAULT 100 CHECK ("usageLimit" >= 0),
  "usedCount" INTEGER NOT NULL DEFAULT 0 CHECK ("usedCount" >= 0),
  "expiresAt" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "isWheelReward" BOOLEAN NOT NULL DEFAULT FALSE,
  "wheelLabel" TEXT NULL,
  "wheelColor" TEXT NULL,
  "conditionType" TEXT NULL CHECK ("conditionType" IS NULL OR "conditionType" IN ('none', 'min_purchase', 'date_range', 'category_or_brand')),
  "conditionDetails" TEXT NULL,
  "minPurchaseAmount" NUMERIC(10, 2) NULL,
  "validFromDate" TEXT NULL,
  "validUntilDate" TEXT NULL,
  "targetCategoryId" TEXT NULL,
  "prizeMessageAr" TEXT NULL
);

ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS public_read_active_coupons ON public.coupons;
CREATE POLICY public_read_active_coupons
  ON public.coupons
  FOR SELECT
  TO anon, authenticated
  USING ("active" = TRUE OR public.is_store_admin());

DROP POLICY IF EXISTS admin_manage_coupons ON public.coupons;
CREATE POLICY admin_manage_coupons
  ON public.coupons
  FOR ALL
  TO authenticated, service_role
  USING (public.is_store_admin())
  WITH CHECK (public.is_store_admin());

-- =====================================================================
-- 5. Store Theme, Hero Images, SEO & Return Policy Settings Table
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.store_settings (
  "id" TEXT PRIMARY KEY DEFAULT 'default',
  "primaryColor" TEXT NOT NULL DEFAULT '#059669',
  "secondaryColor" TEXT NOT NULL DEFAULT '#FF6B00',
  "logoUrl" TEXT NOT NULL DEFAULT '',
  "themePreset" TEXT NOT NULL DEFAULT 'official_green',
  "wheelTargetCouponId" TEXT NULL,
  "heroImageUrl" TEXT NULL,
  "customHeroImages" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "heroSlides" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "visibility" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "seo" JSONB NULL,
  "policy" JSONB NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "heroImageUrl" TEXT NULL;
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "customHeroImages" JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "heroSlides" JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "visibility" JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "seo" JSONB NULL;
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "policy" JSONB NULL;
ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS public_read_store_settings ON public.store_settings;
CREATE POLICY public_read_store_settings
  ON public.store_settings
  FOR SELECT
  TO anon, authenticated
  USING (TRUE);

DROP POLICY IF EXISTS admin_manage_store_settings ON public.store_settings;
CREATE POLICY admin_manage_store_settings
  ON public.store_settings
  FOR ALL
  TO authenticated, service_role
  USING (public.is_store_admin())
  WITH CHECK (public.is_store_admin());

-- =====================================================================
-- 6. Hardened Orders Table (Financial Constraints + Gated Payment Rule)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.orders (
  "id" TEXT PRIMARY KEY,
  "orderNumber" TEXT NOT NULL UNIQUE,
  "userId" TEXT NULL,
  "isGuest" BOOLEAN NOT NULL DEFAULT FALSE,
  "customerName" TEXT NOT NULL,
  "customerEmail" TEXT NOT NULL,
  "customerPhone" TEXT NOT NULL,
  "city" TEXT NOT NULL DEFAULT 'الرياض',
  "district" TEXT NOT NULL,
  "streetAddress" TEXT NOT NULL,
  "notes" TEXT NULL,
  "items" JSONB NOT NULL,
  "subtotal" NUMERIC(10, 2) NOT NULL CHECK ("subtotal" > 0),
  "discountAmount" NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK ("discountAmount" >= 0),
  "referralDiscount" NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK ("referralDiscount" >= 0),
  "couponCode" TEXT NULL,
  "referralCode" TEXT NULL,
  "referralCommission" NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK ("referralCommission" >= 0),
  "shippingFee" NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK ("shippingFee" >= 0),
  "total" NUMERIC(10, 2) NOT NULL CHECK ("total" > 0),
  "paymentMethod" TEXT NOT NULL CHECK (
    "paymentMethod" IN ('mada', 'apple_pay', 'credit_card', 'hyperpay', 'tamara', 'tabby', 'cod')
  ),
  "paymentTransactionId" TEXT NULL,
  "status" TEXT NOT NULL DEFAULT 'new' CHECK (
    "status" IN ('new', 'processing', 'shipped', 'shipping', 'delivered', 'returned')
  ),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Enforce Gated Payment Rule at DB level: BNPL & COD require authenticated non-guest user
  CONSTRAINT gated_payment_requires_user CHECK (
    ("paymentMethod" NOT IN ('tamara', 'tabby', 'cod'))
    OR ("isGuest" = FALSE AND "userId" IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_orders_created_at
  ON public.orders ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS idx_orders_user_id
  ON public.orders ("userId");

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS users_read_own_orders ON public.orders;
CREATE POLICY users_read_own_orders
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (auth.uid()::text = "userId" OR public.is_store_admin());

DROP POLICY IF EXISTS customers_insert_orders ON public.orders;
CREATE POLICY customers_insert_orders
  ON public.orders
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    ("isGuest" = TRUE AND "userId" IS NULL AND "paymentMethod" IN ('mada', 'apple_pay', 'credit_card', 'hyperpay'))
    OR (auth.uid() IS NOT NULL AND auth.uid()::text = "userId" AND "isGuest" = FALSE)
    OR public.is_store_admin()
  );

DROP POLICY IF EXISTS admin_manage_orders ON public.orders;
CREATE POLICY admin_manage_orders
  ON public.orders
  FOR ALL
  TO authenticated, service_role
  USING (public.is_store_admin())
  WITH CHECK (public.is_store_admin());

-- =====================================================================
-- 7. Server-Only Payment Gateway Secrets Table (Zero Client Access)
--    Browser clients (anon & authenticated, even admins) have ZERO access.
--    Only backend server routes using service_role may read or write here.
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.payment_gateway_secrets (
  gateway_key TEXT PRIMARY KEY CHECK (
    gateway_key IN ('moyasar', 'tamara', 'tabby', 'stripe', 'hyperpay')
  ),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mode TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('sandbox', 'live')),
  public_key TEXT NOT NULL DEFAULT '',
  encrypted_secret TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID NULL
);

ALTER TABLE public.payment_gateway_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_gateway_secrets FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_gateway_secrets FROM PUBLIC;
REVOKE ALL ON TABLE public.payment_gateway_secrets FROM anon;
REVOKE ALL ON TABLE public.payment_gateway_secrets FROM authenticated;
GRANT ALL ON TABLE public.payment_gateway_secrets TO service_role;

DROP POLICY IF EXISTS deny_all_client_access_payment_secrets ON public.payment_gateway_secrets;
CREATE POLICY deny_all_client_access_payment_secrets
  ON public.payment_gateway_secrets
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (FALSE)
  WITH CHECK (FALSE);

-- Public Safe Read-Only View (Exposes ONLY enabled/mode/configured flags; NEVER secrets)
CREATE OR REPLACE VIEW public.payment_gateway_public_status
WITH (security_invoker = FALSE) AS
SELECT
  gateway_key,
  enabled,
  mode,
  (LENGTH(TRIM(encrypted_secret)) > 0) AS is_configured
FROM public.payment_gateway_secrets;

REVOKE ALL ON public.payment_gateway_public_status FROM PUBLIC;
GRANT SELECT ON public.payment_gateway_public_status TO anon, authenticated, service_role;

-- Seed default gateway rows with empty secrets (idempotent)
INSERT INTO public.payment_gateway_secrets (gateway_key, enabled, mode, public_key, encrypted_secret)
VALUES
  ('moyasar', TRUE, 'sandbox', '', ''),
  ('tamara', TRUE, 'sandbox', '', ''),
  ('tabby', TRUE, 'sandbox', '', ''),
  ('stripe', TRUE, 'sandbox', '', ''),
  ('hyperpay', TRUE, 'live', '', '')
ON CONFLICT (gateway_key) DO NOTHING;

-- =====================================================================
-- 8. Initial Store Categories & Default Theme Settings Seed (Idempotent)
-- =====================================================================
INSERT INTO public.categories ("id", "nameAr", "nameEn", "slug", "descriptionAr", "bulkDiscountPercent", "hidden")
VALUES
  (
    'cat-accessories',
    'إكسسوارات الهواتف و MagSafe',
    'Phone Accessories & MagSafe',
    'phone-accessories',
    'كفرات أراميد وسيليكون ماج سيف، شواحن GaN سريعة، قواعد سيارة مغناطيسية، وسماعات احترافية.',
    0,
    FALSE
  ),
  (
    'cat-stem',
    'الألعاب الذكية والروبوتات STEM',
    'Smart Toys & STEM Robotics',
    'smart-toys-stem',
    'روبوتات برمجة تفاعلية، طائرات درون تعليمية، وحقائب تجارب علمية وتفكير إبداعي لجميع الأعمار.',
    0,
    FALSE
  ),
  (
    'cat-luxury',
    'الهدايا الفاخرة وإكسسوارات المكتب',
    'Luxury Gifts & Executive Desk',
    'luxury-gifts-desk',
    'بوكسات هدايا تنفيذية، تحف إضاءة عصرية، فواحات ذكية، ومنظمات مكتب فاخرة جاهزة للإهداء.',
    0,
    FALSE
  )
ON CONFLICT ("id") DO NOTHING;

INSERT INTO public.store_settings ("id", "primaryColor", "secondaryColor", "logoUrl", "themePreset", "heroImageUrl")
VALUES (
  'default',
  '#059669',
  '#FF6B00',
  '',
  'official_green',
  '/assets/images/hero_emerald_green_1794905575808.jpg'
)
ON CONFLICT ("id") DO NOTHING;
