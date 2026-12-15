-- =====================================================================
-- Al-Mosamem Al-Aqwa: Hardened Payment & Orders Database Security Schema
-- Target: PostgreSQL / Supabase with Strict Row Level Security (RLS)
-- =====================================================================

-- 1. Server-Only Payment Gateway Secrets Table
--    Browser clients (anon & authenticated) have ZERO read/write access.
--    Only backend server routes authenticating with service_role may access it.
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

-- 2. Public Safe Read-Only View (Exposes ONLY enabled/mode/configured flags; NEVER secrets)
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

-- 3. Hardened Orders Table Constraints & Row Level Security
--    Prevents negative totals, invalid payment methods, and cross-user reads.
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
  -- Enforce Gated Payment Rule at database level: BNPL & COD require non-guest authenticated user
  CONSTRAINT gated_payment_requires_user CHECK (
    ("paymentMethod" NOT IN ('tamara', 'tabby', 'cod'))
    OR ("isGuest" = FALSE AND "userId" IS NOT NULL)
  )
);

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS users_read_own_orders ON public.orders;
CREATE POLICY users_read_own_orders
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (auth.uid()::text = "userId");

DROP POLICY IF EXISTS service_role_manage_orders ON public.orders;
CREATE POLICY service_role_manage_orders
  ON public.orders
  FOR ALL
  TO service_role
  USING (TRUE)
  WITH CHECK (TRUE);
