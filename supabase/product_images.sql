-- =====================================================================
-- Al-Mosamem Al-Aqwa: Product Images Database Storage Schema
-- Target: PostgreSQL / Supabase with Row Level Security (RLS)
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

-- Storefront visitors can view product images
DROP POLICY IF EXISTS public_read_product_images ON public.product_images;
CREATE POLICY public_read_product_images
  ON public.product_images
  FOR SELECT
  TO anon, authenticated
  USING (TRUE);

-- Only backend server (service_role) or verified admins can insert/update/delete images
DROP POLICY IF EXISTS service_role_manage_product_images ON public.product_images;
CREATE POLICY service_role_manage_product_images
  ON public.product_images
  FOR ALL
  TO service_role
  USING (TRUE)
  WITH CHECK (TRUE);
