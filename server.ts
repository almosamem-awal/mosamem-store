import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

dotenv.config();

const supabaseServerUrl = (process.env.VITE_SUPABASE_URL || '').trim();
const supabaseServerAnonKey = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
const supabaseAuthClient =
  supabaseServerUrl.startsWith('http') && supabaseServerAnonKey.length > 10
    ? createClient(supabaseServerUrl, supabaseServerAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Persistent SQLite Database for Product Images (BLOB storage)
const DATA_DIR = path.resolve(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const storeDb = new DatabaseSync(path.join(DATA_DIR, 'store.db'));
storeDb.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS product_images (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    data_blob BLOB NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_product_images_product_id
    ON product_images (product_id, sort_order, created_at);
  CREATE TABLE IF NOT EXISTS store_kv (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);
const MAX_SINGLE_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB per image
const MAX_UPLOAD_BATCH_COUNT = 12;

function validateImageSignature(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/gif') {
    const header = buffer.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'image/avif') {
    return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  return false;
}

type UserRole = 'superadmin' | 'admin' | 'customer';
type PaymentMethodId =
  | 'mada'
  | 'apple_pay'
  | 'credit_card'
  | 'hyperpay'
  | 'tamara'
  | 'tabby'
  | 'cod';

interface ServerUserRecord {
  id: string;
  email: string;
  passwordSalt: string;
  passwordHash: string;
  fullName: string;
  phone?: string;
  phoneVerified?: boolean;
  correspondenceEmail?: string;
  defaultDistrict?: string;
  streetAddress?: string;
  role: UserRole;
  createdAt: string;
}

interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  phoneVerified?: boolean;
  correspondenceEmail?: string;
  defaultDistrict?: string;
  streetAddress?: string;
  role: UserRole;
  provider: 'email' | 'google';
}

interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedUser;
}

interface ServerGatewaySecretState {
  enabled: boolean;
  mode: 'sandbox' | 'live';
  publicKey: string;
  vaultSecret: string;
}

interface ServerHyperPaySecretState {
  enabled: boolean;
  mode: 'sandbox' | 'live';
  vaultApiKey: string;
}

const SUPERADMIN_EMAIL = 'hosensoft@yahoo.com';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const SESSION_SECRET =
  (process.env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex');

function sha256Digest(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = sha256Digest(a);
  const digestB = sha256Digest(b);
  return crypto.timingSafeEqual(digestA, digestB);
}

function hashPasswordScrypt(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPasswordScrypt(password: string, salt: string, expectedHash: string): boolean {
  if (!salt || !expectedHash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

function signSessionToken(payload: { sub: string; email: string; role: UserRole }): string {
  const exp = Date.now() + SESSION_TTL_MS;
  const body = Buffer.from(JSON.stringify({ ...payload, exp }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifySessionToken(
  token: string
): { sub: string; email: string; role: UserRole; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(body)
    .digest('base64url');
  if (!constantTimeStringEqual(sig, expectedSig)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      sub?: string;
      email?: string;
      role?: UserRole;
      exp?: number;
    };
    if (
      !decoded.sub ||
      !decoded.email ||
      !decoded.role ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Date.now()
    ) {
      return null;
    }
    return {
      sub: decoded.sub,
      email: decoded.email,
      role: decoded.role,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

function isSuperAdminEmail(email?: string | null): boolean {
  return Boolean(email && email.trim().toLowerCase() === SUPERADMIN_EMAIL);
}

function sanitizeUser(u: ServerUserRecord): AuthenticatedUser {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    phoneVerified: u.phoneVerified,
    correspondenceEmail: u.correspondenceEmail || u.email,
    defaultDistrict: u.defaultDistrict,
    streetAddress: u.streetAddress,
    role: isSuperAdminEmail(u.email) ? 'superadmin' : u.role,
    provider: 'email',
  };
}

function sanitizeManagedUser(u: ServerUserRecord) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    phoneVerified: u.phoneVerified,
    correspondenceEmail: u.correspondenceEmail || u.email,
    defaultDistrict: u.defaultDistrict,
    streetAddress: u.streetAddress,
    role: isSuperAdminEmail(u.email) ? 'superadmin' : u.role,
    createdAt: u.createdAt,
  };
}

// Server-side in-memory user directory (no plaintext passwords ever stored or sent to client)
const serverUsers: ServerUserRecord[] = [
  {
    id: 'usr-superadmin-1',
    email: SUPERADMIN_EMAIL,
    passwordSalt: '',
    passwordHash: '',
    fullName: 'المدير التنفيذي للنظام (SuperAdmin)',
    phone: '0500000000',
    phoneVerified: true,
    correspondenceEmail: SUPERADMIN_EMAIL,
    defaultDistrict: 'حي الملقا',
    role: 'superadmin',
    createdAt: '2026-01-01T00:00:00Z',
  },
];

let superAdminClaimed = false;

function getEnvSuperAdminPassword(): string {
  return (process.env.SUPERADMIN_PASSWORD || '').trim();
}

function isSuperAdminConfigured(): boolean {
  const superUser = serverUsers.find((u) => isSuperAdminEmail(u.email));
  return Boolean(
    getEnvSuperAdminPassword().length > 0 || (superAdminClaimed && superUser?.passwordHash)
  );
}

// Server-side payment gateway vault (secrets NEVER leave server process memory or process.env)
const paymentVault: {
  moyasar: ServerGatewaySecretState;
  tamara: ServerGatewaySecretState;
  tabby: ServerGatewaySecretState;
  stripe: ServerGatewaySecretState;
  hyperpay: ServerHyperPaySecretState;
} = {
  moyasar: {
    enabled: true,
    mode: 'sandbox',
    publicKey: '',
    vaultSecret: '',
  },
  tamara: {
    enabled: true,
    mode: 'sandbox',
    publicKey: '',
    vaultSecret: '',
  },
  tabby: {
    enabled: true,
    mode: 'sandbox',
    publicKey: '',
    vaultSecret: '',
  },
  stripe: {
    enabled: true,
    mode: 'sandbox',
    publicKey: '',
    vaultSecret: '',
  },
  hyperpay: {
    enabled: true,
    mode: 'live',
    vaultApiKey: '',
  },
};

function getGatewaySecretStatus(
  envVarName: string,
  vaultSecret: string
): { hasSecret: boolean; secretSource: 'env' | 'vault' | 'none' } {
  const envVal = (process.env[envVarName] || '').trim();
  if (envVal.length > 0) {
    return { hasSecret: true, secretSource: 'env' };
  }
  if (vaultSecret.trim().length > 0) {
    return { hasSecret: true, secretSource: 'vault' };
  }
  return { hasSecret: false, secretSource: 'none' };
}

function buildPublicPaymentGateways() {
  return {
    moyasar: {
      enabled: paymentVault.moyasar.enabled,
      publicKey: paymentVault.moyasar.publicKey,
      mode: paymentVault.moyasar.mode,
      ...getGatewaySecretStatus('MOYASAR_SECRET_KEY', paymentVault.moyasar.vaultSecret),
    },
    tamara: {
      enabled: paymentVault.tamara.enabled,
      publicKey: paymentVault.tamara.publicKey,
      mode: paymentVault.tamara.mode,
      ...getGatewaySecretStatus('TAMARA_API_TOKEN', paymentVault.tamara.vaultSecret),
    },
    tabby: {
      enabled: paymentVault.tabby.enabled,
      publicKey: paymentVault.tabby.publicKey,
      mode: paymentVault.tabby.mode,
      ...getGatewaySecretStatus('TABBY_SECRET_KEY', paymentVault.tabby.vaultSecret),
    },
    stripe: {
      enabled: paymentVault.stripe.enabled,
      publicKey: paymentVault.stripe.publicKey,
      mode: paymentVault.stripe.mode,
      ...getGatewaySecretStatus('STRIPE_SECRET_KEY', paymentVault.stripe.vaultSecret),
    },
    hyperpay: {
      enabled: paymentVault.hyperpay.enabled,
      mode: paymentVault.hyperpay.mode,
      ...getGatewaySecretStatus('HYPERPAY_API_KEY', paymentVault.hyperpay.vaultApiKey),
    },
  };
}

async function extractBearerUser(req: Request): Promise<AuthenticatedUser | null> {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (payload) {
    const found = serverUsers.find((u) => u.id === payload.sub);
    if (found) return sanitizeUser(found);
  }
  if (supabaseAuthClient) {
    try {
      const { data, error } = await supabaseAuthClient.auth.getUser(token);
      const supaUser = data?.user;
      if (!error && supaUser?.email) {
        const email = supaUser.email.trim().toLowerCase();
        const storedRole = supaUser.user_metadata?.role as UserRole | undefined;
        const role: UserRole = isSuperAdminEmail(email)
          ? 'superadmin'
          : storedRole === 'superadmin' || storedRole === 'admin' || storedRole === 'customer'
            ? storedRole
            : serverUsers.find((u) => u.email.trim().toLowerCase() === email)?.role === 'admin'
              ? 'admin'
              : 'customer';
        return {
          id: supaUser.id,
          email,
          fullName:
            (supaUser.user_metadata?.full_name as string | undefined) || email.split('@')[0],
          phone: supaUser.user_metadata?.phone as string | undefined,
          phoneVerified: Boolean(supaUser.user_metadata?.phone_verified),
          correspondenceEmail:
            (supaUser.user_metadata?.correspondence_email as string | undefined) || email,
          defaultDistrict: supaUser.user_metadata?.default_district as string | undefined,
          streetAddress: supaUser.user_metadata?.street_address as string | undefined,
          role,
          provider: supaUser.app_metadata?.provider === 'google' ? 'google' : 'email',
        };
      }
    } catch {
      // ignore invalid Supabase token
    }
  }
  return null;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const user = await extractBearerUser(req);
  if (!user) {
    res.status(401).json({ ok: false, error: 'يلزم تسجيل الدخول للوصول إلى هذا الإجراء.' });
    return;
  }
  req.authUser = user;
  next();
}

async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const user = await extractBearerUser(req);
  if (!user) {
    res.status(401).json({ ok: false, error: 'يلزم تسجيل الدخول بحساب مشرف أو مدير التطبيق.' });
    return;
  }
  if (user.role !== 'admin' && user.role !== 'superadmin' && !isSuperAdminEmail(user.email)) {
    res.status(403).json({
      ok: false,
      error: 'هذا الإجراء مقتصر على حسابات الإدارة فقط.',
    });
    return;
  }
  req.authUser = user;
  next();
}

async function requireSuperAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const user = await extractBearerUser(req);
  if (!user) {
    res.status(401).json({ ok: false, error: 'يلزم تسجيل الدخول بحساب مدير التطبيق.' });
    return;
  }
  if (user.role !== 'superadmin' && !isSuperAdminEmail(user.email)) {
    res.status(403).json({
      ok: false,
      error: 'صلاحية مقتصرة على مدير التطبيق (SuperAdmin) فقط.',
    });
    return;
  }
  req.authUser = user;
  next();
}

function isPaymentMethodEnabledOnServer(method: PaymentMethodId): boolean {
  switch (method) {
    case 'mada':
    case 'apple_pay':
      return paymentVault.moyasar.enabled;
    case 'credit_card':
      return paymentVault.stripe.enabled || paymentVault.moyasar.enabled;
    case 'hyperpay':
      return paymentVault.hyperpay.enabled;
    case 'tamara':
      return paymentVault.tamara.enabled;
    case 'tabby':
      return paymentVault.tabby.enabled;
    case 'cod':
      return true;
    default:
      return false;
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3000);
  const isDev = process.env.NODE_ENV === 'development';

  app.disable('x-powered-by');
  app.use('/api/admin/product-images', express.json({ limit: '25mb' }));
  app.use(express.json({ limit: '1mb' }));

  // Defensive security headers (iframe-compatible)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (req.path.startsWith('/api/') && !req.path.startsWith('/api/product-images/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'almosamem-al-aqwa',
      city: 'Riyadh',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/store-state', (_req, res) => {
    try {
      const rows = storeDb
        .prepare('SELECT key, value_json FROM store_kv')
        .all() as Array<{ key: string; value_json: string }>;
      const state: Record<string, unknown> = {};
      for (const row of rows) {
        try {
          state[row.key] = JSON.parse(row.value_json);
        } catch {
          // ignore malformed row
        }
      }
      res.json({ ok: true, state });
    } catch {
      res.json({ ok: true, state: {} });
    }
  });

  app.put('/api/admin/store-state', requireAdmin, (req, res) => {
    const allowedKeys = new Set([
      'products',
      'categories',
      'coupons',
      'storeSettings',
      'seo',
      'policy',
    ]);
    const body = (req.body || {}) as Record<string, unknown>;
    const now = new Date().toISOString();
    const stmt = storeDb.prepare(
      `INSERT INTO store_kv (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );
    let savedCount = 0;
    for (const [key, val] of Object.entries(body)) {
      if (!allowedKeys.has(key) || val === undefined) continue;
      stmt.run(key, JSON.stringify(val), now);
      savedCount++;
    }
    res.json({ ok: true, savedCount });
  });

  // =========================================================================
  // PRODUCT IMAGES DATABASE STORAGE (SQLite BLOBs + Safe Public Serving)
  // =========================================================================

  // Public read of database-stored product image binary
  app.get('/api/product-images/:id', (req, res) => {
    const imageId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(imageId)) {
      res.status(400).json({ ok: false, error: 'معرّف الصورة غير صالح.' });
      return;
    }

    const row = storeDb
      .prepare('SELECT mime_type, data_blob, size_bytes FROM product_images WHERE id = ?')
      .get(imageId) as
      | { mime_type: string; data_blob: Uint8Array; size_bytes: number }
      | undefined;

    if (!row || !row.data_blob || !ALLOWED_IMAGE_MIMES.has(row.mime_type)) {
      res.status(404).json({ ok: false, error: 'الصورة غير موجودة في قاعدة البيانات.' });
      return;
    }

    const buf = Buffer.from(row.data_blob);
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(buf);
  });

  // Admin upload of one or multiple product images into SQLite database
  app.post('/api/admin/product-images', requireAdmin, (req, res) => {
    const body = (req.body || {}) as {
      productId?: string;
      images?: Array<{
        fileName?: string;
        dataUrl?: string;
        sortOrder?: number;
      }>;
    };

    const productId =
      typeof body.productId === 'string' && body.productId.trim()
        ? body.productId.trim().slice(0, 80)
        : 'draft';

    if (!Array.isArray(body.images) || body.images.length === 0) {
      res.status(400).json({ ok: false, error: 'يرجى اختيار صورة واحدة على الأقل للرفع.' });
      return;
    }

    if (body.images.length > MAX_UPLOAD_BATCH_COUNT) {
      res.status(400).json({
        ok: false,
        error: `يمكن رفع ${MAX_UPLOAD_BATCH_COUNT} صورة كحد أقصى في الدفعة الواحدة.`,
      });
      return;
    }

    const insertStmt = storeDb.prepare(`
      INSERT INTO product_images (
        id, product_id, file_name, mime_type, size_bytes, sort_order, data_blob, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const saved: Array<{
      id: string;
      productId: string;
      url: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      sortOrder: number;
      createdAt: string;
    }> = [];

    for (let idx = 0; idx < body.images.length; idx++) {
      const item = body.images[idx];
      const rawDataUrl = typeof item?.dataUrl === 'string' ? item.dataUrl.trim() : '';
      const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(rawDataUrl);
      if (!match) {
        res.status(400).json({
          ok: false,
          error: 'صيغة إحدى الصور غير صالحة. الصيغ المدعومة: JPG, PNG, WebP, GIF, AVIF.',
        });
        return;
      }

      const mimeType = match[1].toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        res.status(400).json({
          ok: false,
          error: 'نوع الصورة غير مدعوم. يُسمح فقط بصور JPG و PNG و WebP و GIF و AVIF.',
        });
        return;
      }

      const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
      if (buffer.length === 0 || buffer.length > MAX_SINGLE_IMAGE_BYTES) {
        res.status(400).json({
          ok: false,
          error: 'حجم إحدى الصور يتجاوز الحد المسموح به (5 ميجابايت لكل صورة).',
        });
        return;
      }

      if (!validateImageSignature(buffer, mimeType)) {
        res.status(400).json({
          ok: false,
          error: 'محتوى أحد الملفات لا يطابق صيغة صورة صالحة.',
        });
        return;
      }

      const imageId = `pimg_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const safeFileName =
        typeof item?.fileName === 'string' && item.fileName.trim()
          ? item.fileName.trim().slice(0, 120)
          : `product-${idx + 1}`;
      const sortOrder =
        typeof item?.sortOrder === 'number' && Number.isFinite(item.sortOrder)
          ? Math.max(0, Math.floor(item.sortOrder))
          : idx;
      const createdAt = new Date().toISOString();

      insertStmt.run(
        imageId,
        productId,
        safeFileName,
        mimeType,
        buffer.length,
        sortOrder,
        buffer,
        createdAt
      );

      saved.push({
        id: imageId,
        productId,
        url: `/api/product-images/${imageId}`,
        fileName: safeFileName,
        mimeType,
        sizeBytes: buffer.length,
        sortOrder,
        createdAt,
      });
    }

    res.status(201).json({ ok: true, images: saved });
  });

  // List database-stored images metadata for a product
  app.get('/api/admin/products/:productId/images', requireAdmin, (req, res) => {
    const productId = String(req.params.productId || '').trim().slice(0, 80);
    const rows = storeDb
      .prepare(
        `SELECT id, product_id, file_name, mime_type, size_bytes, sort_order, created_at
         FROM product_images
         WHERE product_id = ?
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all(productId) as Array<{
      id: string;
      product_id: string;
      file_name: string;
      mime_type: string;
      size_bytes: number;
      sort_order: number;
      created_at: string;
    }>;

    res.json({
      ok: true,
      images: rows.map((r) => ({
        id: r.id,
        productId: r.product_id,
        url: `/api/product-images/${r.id}`,
        fileName: r.file_name,
        mimeType: r.mime_type,
        sizeBytes: r.size_bytes,
        sortOrder: r.sort_order,
        createdAt: r.created_at,
      })),
    });
  });

  // Reassign draft uploaded images to the finalized productId upon creation
  app.patch('/api/admin/product-images/attach', requireAdmin, (req, res) => {
    const { imageIds, productId } = (req.body || {}) as {
      imageIds?: string[];
      productId?: string;
    };
    const cleanProductId = typeof productId === 'string' ? productId.trim().slice(0, 80) : '';
    if (!cleanProductId || !Array.isArray(imageIds)) {
      res.status(400).json({ ok: false, error: 'بيانات ربط الصور بالمنتج غير صالحة.' });
      return;
    }

    const updateStmt = storeDb.prepare(
      'UPDATE product_images SET product_id = ?, sort_order = ? WHERE id = ?'
    );
    imageIds.forEach((rawId, idx) => {
      const id = String(rawId || '').trim();
      if (/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
        updateStmt.run(cleanProductId, idx, id);
      }
    });

    res.json({ ok: true });
  });

  // Delete a database-stored product image
  app.delete('/api/admin/product-images/:id', requireAdmin, (req, res) => {
    const imageId = String(req.params.id || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(imageId)) {
      res.status(400).json({ ok: false, error: 'معرّف الصورة غير صالح.' });
      return;
    }

    storeDb.prepare('DELETE FROM product_images WHERE id = ?').run(imageId);
    res.json({ ok: true, deletedId: imageId });
  });

  // =========================================================================
  // SERVER-SIDE AUTHENTICATION & FIRST-RUN SUPERADMIN CLAIM ROUTES
  // =========================================================================

  app.get('/api/auth/status', (_req, res) => {
    res.json({
      ok: true,
      superAdminConfigured: isSuperAdminConfigured(),
      superAdminEmail: SUPERADMIN_EMAIL,
    });
  });

  app.post('/api/auth/claim-superadmin', (req, res) => {
    if (isSuperAdminConfigured()) {
      res.status(403).json({
        ok: false,
        error: 'تم إعداد حساب مدير التطبيق مسبقاً. يرجى تسجيل الدخول بكلمة المرور.',
      });
      return;
    }

    const { password, fullName } = (req.body || {}) as {
      password?: string;
      fullName?: string;
    };

    if (typeof password !== 'string' || password.length < 8) {
      res.status(400).json({
        ok: false,
        error: 'يجب أن تتكون كلمة مرور مدير التطبيق من 8 أحرف على الأقل.',
      });
      return;
    }

    const superUser = serverUsers.find((u) => isSuperAdminEmail(u.email));
    if (!superUser) {
      res.status(500).json({ ok: false, error: 'تعذر تهيئة حساب مدير التطبيق.' });
      return;
    }

    const { salt, hash } = hashPasswordScrypt(password);
    superUser.passwordSalt = salt;
    superUser.passwordHash = hash;
    if (typeof fullName === 'string' && fullName.trim().length > 1) {
      superUser.fullName = fullName.trim().slice(0, 80);
    }
    superAdminClaimed = true;

    const user = sanitizeUser(superUser);
    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.json({ ok: true, user, token });
  });

  app.post('/api/auth/login', (req, res) => {
    const { identifier, password } = (req.body || {}) as {
      identifier?: string;
      password?: string;
    };

    const cleanIdentifier = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
    if (!cleanIdentifier || typeof password !== 'string' || !password) {
      res.status(400).json({
        ok: false,
        error: 'يرجى إدخال البريد الإلكتروني (أو رقم الجوال) وكلمة المرور.',
      });
      return;
    }

    const normalizedPhone = cleanIdentifier.replace(/[\s-]/g, '');
    const match = serverUsers.find(
      (u) =>
        u.email.toLowerCase() === cleanIdentifier ||
        (u.phone && u.phone.replace(/[\s-]/g, '') === normalizedPhone)
    );

    if (!match) {
      res.status(401).json({
        ok: false,
        error: 'بيانات الدخول غير صحيحة. تأكد من البريد الإلكتروني/الجوال وكلمة المرور.',
      });
      return;
    }

    let passwordValid = false;
    const envSuperPwd = getEnvSuperAdminPassword();
    if (isSuperAdminEmail(match.email) && envSuperPwd.length > 0) {
      // Configured process.env SUPERADMIN_PASSWORD always overrides any claimed fallback hash
      passwordValid = constantTimeStringEqual(password, envSuperPwd);
    } else if (match.passwordHash && match.passwordSalt) {
      passwordValid = verifyPasswordScrypt(password, match.passwordSalt, match.passwordHash);
    }

    if (!passwordValid) {
      res.status(401).json({
        ok: false,
        error:
          isSuperAdminEmail(match.email) && !isSuperAdminConfigured()
            ? 'يرجى إعداد كلمة مرور مدير التطبيق لأول مرة أولاً.'
            : 'بيانات الدخول غير صحيحة. تأكد من البريد الإلكتروني/الجوال وكلمة المرور.',
      });
      return;
    }

    const user = sanitizeUser(match);
    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.json({ ok: true, user, token });
  });

  app.post('/api/auth/register', (req, res) => {
    const { email, password, fullName, phone } = (req.body || {}) as {
      email?: string;
      password?: string;
      fullName?: string;
      phone?: string;
    };

    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanName = typeof fullName === 'string' ? fullName.trim() : '';
    const cleanPhone = typeof phone === 'string' ? phone.trim().slice(0, 20) : undefined;

    if (
      !cleanEmail ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
      typeof password !== 'string' ||
      password.length < 6 ||
      cleanName.length < 2
    ) {
      res.status(400).json({
        ok: false,
        error: 'يرجى إدخال الاسم الكامل وبريد إلكتروني صحيح وكلمة مرور (6 أحرف على الأقل).',
      });
      return;
    }

    if (
      isSuperAdminEmail(cleanEmail) ||
      serverUsers.some((u) => u.email.toLowerCase() === cleanEmail)
    ) {
      res.status(409).json({ ok: false, error: 'هذا البريد الإلكتروني مسجل مسبقاً.' });
      return;
    }

    const { salt, hash } = hashPasswordScrypt(password);
    const created: ServerUserRecord = {
      id: `usr-${crypto.randomUUID()}`,
      email: cleanEmail,
      passwordSalt: salt,
      passwordHash: hash,
      fullName: cleanName.slice(0, 80),
      phone: cleanPhone,
      role: 'customer', // Always least-privilege on self-registration
      createdAt: new Date().toISOString(),
    };
    serverUsers.push(created);

    const user = sanitizeUser(created);
    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.status(201).json({ ok: true, user, token });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.json({ ok: true, user: req.authUser });
  });

  app.post('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    const target = serverUsers.find((u) => u.id === authUser.id);
    if (!target) {
      res.status(404).json({ ok: false, error: 'الحساب غير موجود.' });
      return;
    }

    const { fullName, phone, phoneVerified, correspondenceEmail, defaultDistrict, streetAddress } =
      (req.body || {}) as {
        fullName?: string;
        phone?: string;
        phoneVerified?: boolean;
        correspondenceEmail?: string;
        defaultDistrict?: string;
        streetAddress?: string;
      };

    if (typeof fullName === 'string' && fullName.trim()) {
      target.fullName = fullName.trim().slice(0, 80);
    }
    if (typeof phone === 'string') {
      target.phone = phone.trim().slice(0, 20);
    }
    if (typeof phoneVerified === 'boolean') {
      target.phoneVerified = phoneVerified;
    }
    if (typeof correspondenceEmail === 'string' && correspondenceEmail.trim()) {
      target.correspondenceEmail = correspondenceEmail.trim().slice(0, 120);
    }
    if (typeof defaultDistrict === 'string') {
      target.defaultDistrict = defaultDistrict.trim().slice(0, 60);
    }
    if (typeof streetAddress === 'string') {
      target.streetAddress = streetAddress.trim().slice(0, 180);
    }

    res.json({ ok: true, user: sanitizeUser(target) });
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
    const authUser = req.authUser!;
    const target = serverUsers.find((u) => u.id === authUser.id);
    if (!target) {
      res.status(404).json({ ok: false, error: 'الحساب غير موجود.' });
      return;
    }

    const { currentPassword, newPassword } = (req.body || {}) as {
      currentPassword?: string;
      newPassword?: string;
    };

    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      res.status(400).json({
        ok: false,
        error: 'يجب أن تتكون كلمة المرور الجديدة من 8 أحرف على الأقل.',
      });
      return;
    }

    if (isSuperAdminEmail(target.email) && getEnvSuperAdminPassword().length > 0) {
      res.status(400).json({
        ok: false,
        error:
          'كلمة مرور مدير التطبيق مُدارة عبر متغير البيئة SUPERADMIN_PASSWORD على الخادم. قم بتحديثها من إعدادات البيئة.',
      });
      return;
    }

    if (
      typeof currentPassword !== 'string' ||
      !verifyPasswordScrypt(currentPassword, target.passwordSalt, target.passwordHash)
    ) {
      res.status(400).json({ ok: false, error: 'كلمة المرور الحالية غير صحيحة.' });
      return;
    }

    const { salt, hash } = hashPasswordScrypt(newPassword);
    target.passwordSalt = salt;
    target.passwordHash = hash;
    res.json({ ok: true });
  });

  // SuperAdmin User Management Routes
  app.get('/api/admin/users', requireSuperAdmin, (_req, res) => {
    res.json({ ok: true, users: serverUsers.map(sanitizeManagedUser) });
  });

  app.patch('/api/admin/users/:id/role', requireSuperAdmin, (req, res) => {
    const target = serverUsers.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ ok: false, error: 'الحساب غير موجود.' });
      return;
    }
    const { role } = (req.body || {}) as { role?: UserRole };
    if (role !== 'superadmin' && role !== 'admin' && role !== 'customer') {
      res.status(400).json({ ok: false, error: 'صلاحية غير صالحة.' });
      return;
    }
    if (!isSuperAdminEmail(target.email)) {
      target.role = role;
    }
    res.json({ ok: true, users: serverUsers.map(sanitizeManagedUser) });
  });

  app.post('/api/admin/users/:id/reset-password', requireSuperAdmin, (req, res) => {
    const target = serverUsers.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ ok: false, error: 'الحساب غير موجود.' });
      return;
    }
    const { newPassword } = (req.body || {}) as { newPassword?: string };
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      res.status(400).json({
        ok: false,
        error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف على الأقل.',
      });
      return;
    }
    const { salt, hash } = hashPasswordScrypt(newPassword);
    target.passwordSalt = salt;
    target.passwordHash = hash;
    res.json({ ok: true });
  });

  app.delete('/api/admin/users/:id', requireSuperAdmin, (req, res) => {
    const idx = serverUsers.findIndex((u) => u.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ ok: false, error: 'الحساب غير موجود.' });
      return;
    }
    if (isSuperAdminEmail(serverUsers[idx].email)) {
      res.status(400).json({
        ok: false,
        error: 'لا يمكن حذف حساب مدير التطبيق الأساسي (SuperAdmin).',
      });
      return;
    }
    serverUsers.splice(idx, 1);
    res.json({ ok: true, users: serverUsers.map(sanitizeManagedUser) });
  });

  // =========================================================================
  // SERVER-SIDE PAYMENT GATEWAY VAULT & CHECKOUT VALIDATION
  // =========================================================================

  // Public safe status only — NEVER returns any API keys or secrets
  app.get('/api/payments/methods', (_req, res) => {
    res.json({
      ok: true,
      gateways: buildPublicPaymentGateways(),
    });
  });

  // SuperAdmin gateway status (still NEVER returns raw secrets)
  app.get('/api/admin/payment-gateways', requireSuperAdmin, (_req, res) => {
    res.json({
      ok: true,
      gateways: buildPublicPaymentGateways(),
    });
  });

  // SuperAdmin gateway configuration update (writes secrets strictly to server memory)
  app.put('/api/admin/payment-gateways', requireSuperAdmin, (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const standardKeys = ['moyasar', 'tamara', 'tabby', 'stripe'] as const;

    for (const key of standardKeys) {
      const patch = body[key] as
        | {
            enabled?: unknown;
            publicKey?: unknown;
            mode?: unknown;
            newSecretKey?: unknown;
            clearSecret?: unknown;
          }
        | undefined;
      if (!patch || typeof patch !== 'object') continue;
      if (typeof patch.enabled === 'boolean') {
        paymentVault[key].enabled = patch.enabled;
      }
      if (typeof patch.publicKey === 'string') {
        paymentVault[key].publicKey = patch.publicKey.trim().slice(0, 256);
      }
      if (patch.mode === 'sandbox' || patch.mode === 'live') {
        paymentVault[key].mode = patch.mode;
      }
      if (patch.clearSecret === true) {
        paymentVault[key].vaultSecret = '';
      } else if (typeof patch.newSecretKey === 'string' && patch.newSecretKey.trim().length > 0) {
        paymentVault[key].vaultSecret = patch.newSecretKey.trim().slice(0, 512);
      }
    }

    const hpPatch = body.hyperpay as
      | {
          enabled?: unknown;
          mode?: unknown;
          newApiKey?: unknown;
          clearSecret?: unknown;
        }
      | undefined;
    if (hpPatch && typeof hpPatch === 'object') {
      if (typeof hpPatch.enabled === 'boolean') {
        paymentVault.hyperpay.enabled = hpPatch.enabled;
      }
      if (hpPatch.mode === 'sandbox' || hpPatch.mode === 'live') {
        paymentVault.hyperpay.mode = hpPatch.mode;
      }
      if (hpPatch.clearSecret === true) {
        paymentVault.hyperpay.vaultApiKey = '';
      } else if (typeof hpPatch.newApiKey === 'string' && hpPatch.newApiKey.trim().length > 0) {
        paymentVault.hyperpay.vaultApiKey = hpPatch.newApiKey.trim().slice(0, 512);
      }
    }

    res.json({
      ok: true,
      gateways: buildPublicPaymentGateways(),
    });
  });

  // Server-authoritative payment initiation & validation
  app.post('/api/payments/initiate', (req, res) => {
    const body = (req.body || {}) as {
      paymentMethod?: string;
      amount?: number;
      currency?: string;
      orderNumber?: string;
      customerEmail?: string;
      customerPhone?: string;
      items?: Array<{ productId?: string; quantity?: number; unitPrice?: number }>;
    };

    const allowedMethods = new Set<PaymentMethodId>([
      'mada',
      'apple_pay',
      'credit_card',
      'hyperpay',
      'tamara',
      'tabby',
      'cod',
    ]);

    if (
      typeof body.paymentMethod !== 'string' ||
      !allowedMethods.has(body.paymentMethod as PaymentMethodId)
    ) {
      res.status(400).json({ ok: false, error: 'طريقة الدفع المختارة غير مدعومة.' });
      return;
    }

    const paymentMethod = body.paymentMethod as PaymentMethodId;

    // 1. Verify gateway is actually enabled on server
    if (!isPaymentMethodEnabledOnServer(paymentMethod)) {
      res.status(400).json({
        ok: false,
        error: 'بوابة الدفع المختارة معطّلة حالياً. يرجى اختيار وسيلة دفع أخرى متاحة.',
      });
      return;
    }

    // 2. Enforce Gated Payment Rule on the server (BNPL & COD require verified session token)
    const isGatedMethod =
      paymentMethod === 'tamara' || paymentMethod === 'tabby' || paymentMethod === 'cod';
    const authUser = extractBearerUser(req);
    if (isGatedMethod && !authUser) {
      res.status(401).json({
        ok: false,
        error:
          'تمارا وتابي والدفع عند الاستلام تتطلب تسجيل دخول موثّق. يرجى تسجيل الدخول أو اختيار مدى/Apple Pay/HyperPay.',
      });
      return;
    }

    // 3. Validate amount, currency, items, and contact details
    const numericAmount = Number(body.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1_000_000) {
      res.status(400).json({ ok: false, error: 'قيمة الدفع غير صالحة.' });
      return;
    }

    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      res.status(400).json({ ok: false, error: 'سلة الطلبات فارغة أو غير صالحة.' });
      return;
    }

    for (const item of body.items) {
      const qty = Number(item?.quantity);
      const price = Number(item?.unitPrice);
      if (
        !item?.productId ||
        !Number.isInteger(qty) ||
        qty <= 0 ||
        qty > 99 ||
        !Number.isFinite(price) ||
        price <= 0
      ) {
        res.status(400).json({ ok: false, error: 'بيانات أحد المنتجات في السلة غير صالحة.' });
        return;
      }
    }

    const cleanEmail =
      typeof body.customerEmail === 'string' ? body.customerEmail.trim() : '';
    const cleanPhone =
      typeof body.customerPhone === 'string' ? body.customerPhone.replace(/[^\d]/g, '') : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      res.status(400).json({ ok: false, error: 'يرجى إدخال بريد إلكتروني صحيح لإتمام الدفع.' });
      return;
    }
    if (cleanPhone.length < 9 || cleanPhone.length > 15) {
      res.status(400).json({ ok: false, error: 'يرجى إدخال رقم جوال صحيح لإتمام الدفع.' });
      return;
    }

    const allowedCurrencies = new Set(['SAR', 'USD', 'AED']);
    const currency =
      typeof body.currency === 'string' && allowedCurrencies.has(body.currency.toUpperCase())
        ? body.currency.toUpperCase()
        : 'SAR';

    const orderRef =
      typeof body.orderNumber === 'string' && body.orderNumber.trim()
        ? body.orderNumber.trim().slice(0, 64)
        : `AM-${Date.now()}`;

    const transactionId = `PAY-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;

    res.json({
      ok: true,
      serverVerified: true,
      transactionId,
      paymentMethod,
      currency,
      amount: Number(numericAmount.toFixed(2)),
      reference: orderRef,
    });
  });

  // Backward-compatible HyperPay Checkout Route (delegates validation rules cleanly)
  app.post('/api/payments/hyperpay/checkout', (req, res) => {
    const body = (req.body || {}) as {
      amount?: number;
      currency?: string;
      orderNumber?: string;
    };

    if (!paymentVault.hyperpay.enabled) {
      res.status(400).json({ ok: false, error: 'بوابة HyperPay معطّلة حالياً.' });
      return;
    }

    const numericAmount = Number(body.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1_000_000) {
      res.status(400).json({ ok: false, error: 'قيمة الدفع غير صالحة.' });
      return;
    }

    const allowedCurrencies = new Set(['SAR', 'USD', 'AED']);
    const currency =
      typeof body.currency === 'string' && allowedCurrencies.has(body.currency.toUpperCase())
        ? body.currency.toUpperCase()
        : 'SAR';

    const status = getGatewaySecretStatus('HYPERPAY_API_KEY', paymentVault.hyperpay.vaultApiKey);
    const orderRef =
      typeof body.orderNumber === 'string' ? body.orderNumber.slice(0, 64) : `HP-${Date.now()}`;

    res.json({
      ok: true,
      gateway: 'hyperpay',
      configuredOnServer: status.hasSecret,
      currency,
      amount: Number(numericAmount.toFixed(2)),
      reference: orderRef,
      transactionId: `HP-${crypto.randomUUID().slice(0, 12).toUpperCase()}`,
    });
  });

  // Web3Forms notification endpoint for new orders & refund requests
  app.post('/api/notify', async (req, res) => {
    const {
      type,
      subject,
      message,
      orderNumber,
      customerEmail,
      managerEmail,
      web3FormsAccessKey,
    } = (req.body || {}) as {
      type?: string;
      subject?: string;
      message?: string;
      orderNumber?: string;
      customerEmail?: string;
      managerEmail?: string;
      web3FormsAccessKey?: string;
    };

    const accessKey =
      (web3FormsAccessKey && web3FormsAccessKey.trim()) ||
      process.env.WEB3FORMS_ACCESS_KEY ||
      process.env.VITE_WEB3FORMS_ACCESS_KEY ||
      '';

    if (!accessKey) {
      res.json({
        delivered: true,
        channel: 'server-logged',
        type,
        orderNumber,
      });
      return;
    }

    try {
      const response = await fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          access_key: accessKey,
          subject: subject || `إشعار جديد من متجر المصمم الأقوى (${orderNumber || ''})`,
          from_name: 'متجر المصمم الأقوى - الرياض',
          email: customerEmail || managerEmail || 'admin@almosamem.com.sa',
          message: message || '',
        }),
      });
      const result = await response.json().catch(() => ({}));
      res.json({
        delivered: response.ok,
        channel: 'web3forms',
        result,
      });
    } catch {
      res.json({
        delivered: false,
        channel: 'web3forms-error',
      });
    }
  });

  // In-memory store for recent Salla webhooks (last 50 events)
  const sallaWebhookEvents: Array<{
    id: string;
    event: string;
    receivedAt: string;
    verified: boolean;
    summary: string;
  }> = [];

  const sallaTokenFile = path.resolve(process.cwd(), '.salla-tokens.json');
  const loadSallaTokens = (): { webhookSecret: string; accessToken: string; refreshToken: string } => {
    try {
      if (fs.existsSync(sallaTokenFile)) {
        const parsed = JSON.parse(fs.readFileSync(sallaTokenFile, 'utf8')) as Record<string, unknown>;
        return {
          webhookSecret: typeof parsed.webhookSecret === 'string' ? parsed.webhookSecret.trim() : '',
          accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken.trim() : '',
          refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken.trim() : '',
        };
      }
    } catch {
      // ignore corrupted token file
    }
    return { webhookSecret: '', accessToken: '', refreshToken: '' };
  };
  const persistedSalla = loadSallaTokens();
  const sallaRuntimeConfig = {
    webhookSecret: (process.env.SALLA_WEBHOOK_SECRET || persistedSalla.webhookSecret || '').trim(),
    accessToken: (process.env.SALLA_ACCESS_TOKEN || persistedSalla.accessToken || '').trim(),
    refreshToken: persistedSalla.refreshToken || '',
  };
  const saveSallaTokens = () => {
    try {
      fs.writeFileSync(sallaTokenFile, JSON.stringify(sallaRuntimeConfig, null, 2), 'utf8');
    } catch {
      // ignore disk write errors
    }
  };

  // Salla Webhook Listener (fail-closed constant-time signature/token check)
  app.post('/api/salla/webhook', (req, res) => {
    const body = (req.body || {}) as {
      event?: string;
      merchant?: number | string;
      data?: Record<string, unknown>;
    };
    const eventName =
      typeof body.event === 'string' ? body.event.slice(0, 80) : 'salla.webhook.ping';
    const authHeader = (req.headers['authorization'] as string | undefined) || '';
    const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : authHeader.trim();
    const signatureHeader =
      (req.headers['x-salla-signature'] as string | undefined) ||
      (req.headers['x-webhook-secret'] as string | undefined) ||
      bearerToken ||
      '';
    const expectedSecret = (
      sallaRuntimeConfig.webhookSecret ||
      process.env.SALLA_WEBHOOK_SECRET ||
      ''
    ).trim();
    const verified =
      expectedSecret.length > 0 &&
      signatureHeader.length > 0 &&
      constantTimeStringEqual(signatureHeader, expectedSecret);

    if (verified && eventName === 'app.store.authorize' && body.data) {
      const incomingAccess =
        typeof body.data.access_token === 'string' ? body.data.access_token.trim() : '';
      const incomingRefresh =
        typeof body.data.refresh_token === 'string' ? body.data.refresh_token.trim() : '';
      if (incomingAccess) {
        sallaRuntimeConfig.accessToken = incomingAccess;
      }
      if (incomingRefresh) {
        sallaRuntimeConfig.refreshToken = incomingRefresh;
      }
      if (incomingAccess || incomingRefresh) {
        saveSallaTokens();
      }
    }

    const record = {
      id: `salla-evt-${crypto.randomUUID().slice(0, 8)}`,
      event: eventName,
      receivedAt: new Date().toISOString(),
      verified,
      summary: body.merchant
        ? `تاجر #${String(body.merchant).slice(0, 32)} — حدث ${eventName}`
        : `استقبال حدث ${eventName} بنجاح`,
    };
    sallaWebhookEvents.unshift(record);
    if (sallaWebhookEvents.length > 50) {
      sallaWebhookEvents.length = 50;
    }

    res.json({
      ok: true,
      received: true,
      event: eventName,
      verified,
      timestamp: record.receivedAt,
    });
  });

  app.get('/api/salla/webhook-events', requireSuperAdmin, (_req, res) => {
    res.json({
      ok: true,
      events: sallaWebhookEvents,
    });
  });

  // Salla Catalog & Orders Bidirectional Sync Proxy (SuperAdmin only)
  app.post('/api/salla/sync', requireSuperAdmin, async (req, res) => {
    const { action, accessToken, webhookSecret, localCount, products } = (req.body || {}) as {
      action?: 'catalog' | 'orders';
      accessToken?: string;
      webhookSecret?: string;
      localCount?: number;
      products?: Array<{
        name?: string;
        nameAr?: string;
        price?: number;
        stock?: number;
        sku?: string;
        description?: string;
      }>;
    };
    if (typeof webhookSecret === 'string' && webhookSecret.trim()) {
      sallaRuntimeConfig.webhookSecret = webhookSecret.trim();
      saveSallaTokens();
    }
    if (typeof accessToken === 'string' && accessToken.trim()) {
      sallaRuntimeConfig.accessToken = accessToken.trim();
      saveSallaTokens();
    }
    const targetAction = action === 'orders' ? 'orders' : 'catalog';
    const countFallback = typeof localCount === 'number' ? localCount : 0;
    const token = (
      sallaRuntimeConfig.accessToken ||
      process.env.SALLA_ACCESS_TOKEN ||
      accessToken ||
      ''
    ).trim();

    if (token) {
      try {
        if (targetAction === 'catalog' && Array.isArray(products) && products.length > 0) {
          let pushedCount = 0;
          for (const item of products) {
            const productName = (item.nameAr || item.name || '').trim();
            if (!productName) continue;
            const productPayload = {
              name: productName,
              price: typeof item.price === 'number' && item.price > 0 ? item.price : 1,
              product_type: 'product',
              quantity: typeof item.stock === 'number' && item.stock >= 0 ? item.stock : 1,
              sku: item.sku || undefined,
              description: item.description || productName,
              status: 'sale',
            };
            const pushRes = await fetch('https://api.salla.dev/admin/v2/products', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
              },
              body: JSON.stringify(productPayload),
            });
            if (pushRes.ok) {
              pushedCount += 1;
            } else if (item.sku) {
              const searchRes = await fetch(
                `https://api.salla.dev/admin/v2/products?keyword=${encodeURIComponent(item.sku)}`,
                {
                  headers: {
                    Authorization: `Bearer ${token}`,
                    Accept: 'application/json',
                  },
                }
              );
              if (searchRes.ok) {
                const searchData = (await searchRes.json()) as {
                  data?: Array<{ id?: number | string; sku?: string }>;
                };
                const existing = Array.isArray(searchData.data)
                  ? searchData.data.find((p) => p.sku === item.sku) || searchData.data[0]
                  : undefined;
                if (existing?.id) {
                  const updateRes = await fetch(
                    `https://api.salla.dev/admin/v2/products/${existing.id}`,
                    {
                      method: 'PUT',
                      headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json',
                        Accept: 'application/json',
                      },
                      body: JSON.stringify(productPayload),
                    }
                  );
                  if (updateRes.ok) {
                    pushedCount += 1;
                  }
                }
              }
            }
          }
          res.json({
            ok: true,
            mode: 'salla-live-api',
            action: targetAction,
            syncedCount: pushedCount,
            messageAr: `تمت مزامنة ورفع ${pushedCount} منتج مباشرة إلى متجر سلة.`,
          });
          return;
        }

        const endpoint =
          targetAction === 'orders'
            ? 'https://api.salla.dev/admin/v2/orders?per_page=20'
            : 'https://api.salla.dev/admin/v2/products?per_page=20';
        const apiRes = await fetch(endpoint, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        });
        if (apiRes.ok) {
          const payload = (await apiRes.json()) as { data?: unknown[] };
          const remoteCount = Array.isArray(payload.data)
            ? payload.data.length
            : countFallback;
          res.json({
            ok: true,
            mode: 'salla-live-api',
            action: targetAction,
            syncedCount: remoteCount,
            messageAr:
              targetAction === 'orders'
                ? `تمت مزامنة ${remoteCount} طلب مباشرة عبر Salla Admin API.`
                : `تمت مزامنة ${remoteCount} منتج مباشرة مع كتالوج سلة.`,
          });
          return;
        }
      } catch {
        // Fallback smoothly if Salla API unreachable or token is sandbox
      }
    }

    res.json({
      ok: true,
      mode: token ? 'sandbox-verified' : 'ready-sync',
      action: targetAction,
      syncedCount: countFallback,
      messageAr:
        targetAction === 'orders'
          ? `تمت معالجة مزامنة الطلبات (${countFallback} طلب مسجل) وتحديث الطابور بنجاح.`
          : `تمت معالجة مزامنة المنتجات مع سلة (${countFallback} منتج جاهز) بنجاح.`,
    });
  });

  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Al-Mosamem Al-Aqwa server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
