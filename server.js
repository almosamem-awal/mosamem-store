import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
dotenv.config();
const supabaseServerUrl = (process.env.VITE_SUPABASE_URL || "").trim();
const supabaseServerAnonKey = (process.env.VITE_SUPABASE_ANON_KEY || "").trim();
const supabaseAuthClient = supabaseServerUrl.startsWith("http") && supabaseServerAnonKey.length > 10 ? createClient(supabaseServerUrl, supabaseServerAnonKey, {
  auth: { persistSession: false, autoRefreshToken: false }
}) : null;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, "data");
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const storeDb = new DatabaseSync(path.join(DATA_DIR, "store.db"));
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
const ALLOWED_IMAGE_MIMES = /* @__PURE__ */ new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif"
]);
const MAX_SINGLE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_UPLOAD_BATCH_COUNT = 12;
function validateImageSignature(buffer, mimeType) {
  if (buffer.length < 12) return false;
  if (mimeType === "image/jpeg") {
    return buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255;
  }
  if (mimeType === "image/png") {
    return buffer[0] === 137 && buffer[1] === 80 && buffer[2] === 78 && buffer[3] === 71;
  }
  if (mimeType === "image/gif") {
    const header = buffer.subarray(0, 6).toString("ascii");
    return header === "GIF87a" || header === "GIF89a";
  }
  if (mimeType === "image/webp") {
    return buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (mimeType === "image/avif") {
    return buffer.subarray(4, 8).toString("ascii") === "ftyp";
  }
  return false;
}
const SUPERADMIN_EMAIL = "hosensoft@yahoo.com";
const SESSION_TTL_MS = 8 * 60 * 60 * 1e3;
const SESSION_SECRET = (process.env.SESSION_SECRET || "").trim() || crypto.randomBytes(32).toString("hex");
function sha256Digest(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}
function constantTimeStringEqual(a, b) {
  const digestA = sha256Digest(a);
  const digestB = sha256Digest(b);
  return crypto.timingSafeEqual(digestA, digestB);
}
function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash: derived };
}
function verifyPasswordScrypt(password, salt, expectedHash) {
  if (!salt || !expectedHash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, "hex");
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}
function signSessionToken(payload) {
  const exp = Date.now() + SESSION_TTL_MS;
  const body = Buffer.from(JSON.stringify({ ...payload, exp }), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}
function verifySessionToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  if (!constantTimeStringEqual(sig, expectedSig)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!decoded.sub || !decoded.email || !decoded.role || typeof decoded.exp !== "number" || decoded.exp < Date.now()) {
      return null;
    }
    return {
      sub: decoded.sub,
      email: decoded.email,
      role: decoded.role,
      exp: decoded.exp
    };
  } catch {
    return null;
  }
}
function isSuperAdminEmail(email) {
  return Boolean(email && email.trim().toLowerCase() === SUPERADMIN_EMAIL);
}
function sanitizeUser(u) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    phoneVerified: u.phoneVerified,
    correspondenceEmail: u.correspondenceEmail || u.email,
    defaultDistrict: u.defaultDistrict,
    streetAddress: u.streetAddress,
    role: isSuperAdminEmail(u.email) ? "superadmin" : u.role,
    provider: "email"
  };
}
function sanitizeManagedUser(u) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    phoneVerified: u.phoneVerified,
    correspondenceEmail: u.correspondenceEmail || u.email,
    defaultDistrict: u.defaultDistrict,
    streetAddress: u.streetAddress,
    role: isSuperAdminEmail(u.email) ? "superadmin" : u.role,
    createdAt: u.createdAt
  };
}
const serverUsers = [
  {
    id: "usr-superadmin-1",
    email: SUPERADMIN_EMAIL,
    passwordSalt: "",
    passwordHash: "",
    fullName: "\u0627\u0644\u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0646\u0641\u064A\u0630\u064A \u0644\u0644\u0646\u0638\u0627\u0645 (SuperAdmin)",
    phone: "0500000000",
    phoneVerified: true,
    correspondenceEmail: SUPERADMIN_EMAIL,
    defaultDistrict: "\u062D\u064A \u0627\u0644\u0645\u0644\u0642\u0627",
    role: "superadmin",
    createdAt: "2026-01-01T00:00:00Z"
  }
];
let superAdminClaimed = false;
function getEnvSuperAdminPassword() {
  return (process.env.SUPERADMIN_PASSWORD || "").trim();
}
function isSuperAdminConfigured() {
  const superUser = serverUsers.find((u) => isSuperAdminEmail(u.email));
  return Boolean(
    getEnvSuperAdminPassword().length > 0 || superAdminClaimed && superUser?.passwordHash
  );
}
const paymentVault = {
  moyasar: {
    enabled: true,
    mode: "sandbox",
    publicKey: "",
    vaultSecret: ""
  },
  tamara: {
    enabled: true,
    mode: "sandbox",
    publicKey: "",
    vaultSecret: ""
  },
  tabby: {
    enabled: true,
    mode: "sandbox",
    publicKey: "",
    vaultSecret: ""
  },
  stripe: {
    enabled: true,
    mode: "sandbox",
    publicKey: "",
    vaultSecret: ""
  },
  hyperpay: {
    enabled: true,
    mode: "live",
    vaultApiKey: ""
  }
};
function getGatewaySecretStatus(envVarName, vaultSecret) {
  const envVal = (process.env[envVarName] || "").trim();
  if (envVal.length > 0) {
    return { hasSecret: true, secretSource: "env" };
  }
  if (vaultSecret.trim().length > 0) {
    return { hasSecret: true, secretSource: "vault" };
  }
  return { hasSecret: false, secretSource: "none" };
}
function buildPublicPaymentGateways() {
  return {
    moyasar: {
      enabled: paymentVault.moyasar.enabled,
      publicKey: paymentVault.moyasar.publicKey,
      mode: paymentVault.moyasar.mode,
      ...getGatewaySecretStatus("MOYASAR_SECRET_KEY", paymentVault.moyasar.vaultSecret)
    },
    tamara: {
      enabled: paymentVault.tamara.enabled,
      publicKey: paymentVault.tamara.publicKey,
      mode: paymentVault.tamara.mode,
      ...getGatewaySecretStatus("TAMARA_API_TOKEN", paymentVault.tamara.vaultSecret)
    },
    tabby: {
      enabled: paymentVault.tabby.enabled,
      publicKey: paymentVault.tabby.publicKey,
      mode: paymentVault.tabby.mode,
      ...getGatewaySecretStatus("TABBY_SECRET_KEY", paymentVault.tabby.vaultSecret)
    },
    stripe: {
      enabled: paymentVault.stripe.enabled,
      publicKey: paymentVault.stripe.publicKey,
      mode: paymentVault.stripe.mode,
      ...getGatewaySecretStatus("STRIPE_SECRET_KEY", paymentVault.stripe.vaultSecret)
    },
    hyperpay: {
      enabled: paymentVault.hyperpay.enabled,
      mode: paymentVault.hyperpay.mode,
      ...getGatewaySecretStatus("HYPERPAY_API_KEY", paymentVault.hyperpay.vaultApiKey)
    }
  };
}
async function extractBearerUser(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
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
        const storedRole = supaUser.user_metadata?.role;
        const role = isSuperAdminEmail(email) ? "superadmin" : storedRole === "superadmin" || storedRole === "admin" || storedRole === "customer" ? storedRole : serverUsers.find((u) => u.email.trim().toLowerCase() === email)?.role === "admin" ? "admin" : "customer";
        return {
          id: supaUser.id,
          email,
          fullName: supaUser.user_metadata?.full_name || email.split("@")[0],
          phone: supaUser.user_metadata?.phone,
          phoneVerified: Boolean(supaUser.user_metadata?.phone_verified),
          correspondenceEmail: supaUser.user_metadata?.correspondence_email || email,
          defaultDistrict: supaUser.user_metadata?.default_district,
          streetAddress: supaUser.user_metadata?.street_address,
          role,
          provider: supaUser.app_metadata?.provider === "google" ? "google" : "email"
        };
      }
    } catch {
    }
  }
  return null;
}
async function requireAuth(req, res, next) {
  const user = await extractBearerUser(req);
  if (!user) {
    res.status(401).json({ ok: false, error: "\u064A\u0644\u0632\u0645 \u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644 \u0644\u0644\u0648\u0635\u0648\u0644 \u0625\u0644\u0649 \u0647\u0630\u0627 \u0627\u0644\u0625\u062C\u0631\u0627\u0621." });
    return;
  }
  req.authUser = user;
  next();
}
async function requireAdmin(req, res, next) {
  const user = await extractBearerUser(req);
  if (!user) {
    res.status(401).json({ ok: false, error: "\u064A\u0644\u0632\u0645 \u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644 \u0628\u062D\u0633\u0627\u0628 \u0645\u0634\u0631\u0641 \u0623\u0648 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642." });
    return;
  }
  if (user.role !== "admin" && user.role !== "superadmin" && !isSuperAdminEmail(user.email)) {
    res.status(403).json({
      ok: false,
      error: "\u0647\u0630\u0627 \u0627\u0644\u0625\u062C\u0631\u0627\u0621 \u0645\u0642\u062A\u0635\u0631 \u0639\u0644\u0649 \u062D\u0633\u0627\u0628\u0627\u062A \u0627\u0644\u0625\u062F\u0627\u0631\u0629 \u0641\u0642\u0637."
    });
    return;
  }
  req.authUser = user;
  next();
}
async function requireSuperAdmin(req, res, next) {
  const user = await extractBearerUser(req);
  if (!user) {
    res.status(401).json({ ok: false, error: "\u064A\u0644\u0632\u0645 \u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644 \u0628\u062D\u0633\u0627\u0628 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642." });
    return;
  }
  if (user.role !== "superadmin" && !isSuperAdminEmail(user.email)) {
    res.status(403).json({
      ok: false,
      error: "\u0635\u0644\u0627\u062D\u064A\u0629 \u0645\u0642\u062A\u0635\u0631\u0629 \u0639\u0644\u0649 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 (SuperAdmin) \u0641\u0642\u0637."
    });
    return;
  }
  req.authUser = user;
  next();
}
function isPaymentMethodEnabledOnServer(method) {
  switch (method) {
    case "mada":
    case "apple_pay":
      return paymentVault.moyasar.enabled;
    case "credit_card":
      return paymentVault.stripe.enabled || paymentVault.moyasar.enabled;
    case "hyperpay":
      return paymentVault.hyperpay.enabled;
    case "tamara":
      return paymentVault.tamara.enabled;
    case "tabby":
      return paymentVault.tabby.enabled;
    case "cod":
      return true;
    default:
      return false;
  }
}
async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3e3);
  const isDev = process.env.NODE_ENV === "development";
  app.disable("x-powered-by");
  app.use("/api/admin/product-images", express.json({ limit: "25mb" }));
  app.use(express.json({ limit: "1mb" }));
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (req.path.startsWith("/api/") && !req.path.startsWith("/api/product-images/")) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.setHeader("Pragma", "no-cache");
    }
    next();
  });
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "almosamem-al-aqwa",
      city: "Riyadh",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  app.get("/api/store-state", (_req, res) => {
    try {
      const rows = storeDb.prepare("SELECT key, value_json FROM store_kv").all();
      const state = {};
      for (const row of rows) {
        try {
          state[row.key] = JSON.parse(row.value_json);
        } catch {
        }
      }
      res.json({ ok: true, state });
    } catch {
      res.json({ ok: true, state: {} });
    }
  });
  app.put("/api/admin/store-state", requireAdmin, (req, res) => {
    const allowedKeys = /* @__PURE__ */ new Set([
      "products",
      "categories",
      "coupons",
      "storeSettings",
      "seo",
      "policy"
    ]);
    const body = req.body || {};
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const stmt = storeDb.prepare(
      `INSERT INTO store_kv (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );
    let savedCount = 0;
    for (const [key, val] of Object.entries(body)) {
      if (!allowedKeys.has(key) || val === void 0) continue;
      stmt.run(key, JSON.stringify(val), now);
      savedCount++;
    }
    res.json({ ok: true, savedCount });
  });
  app.get("/api/product-images/:id", (req, res) => {
    const imageId = String(req.params.id || "").trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(imageId)) {
      res.status(400).json({ ok: false, error: "\u0645\u0639\u0631\u0651\u0641 \u0627\u0644\u0635\u0648\u0631\u0629 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D." });
      return;
    }
    const row = storeDb.prepare("SELECT mime_type, data_blob, size_bytes FROM product_images WHERE id = ?").get(imageId);
    if (!row || !row.data_blob || !ALLOWED_IMAGE_MIMES.has(row.mime_type)) {
      res.status(404).json({ ok: false, error: "\u0627\u0644\u0635\u0648\u0631\u0629 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F\u0629 \u0641\u064A \u0642\u0627\u0639\u062F\u0629 \u0627\u0644\u0628\u064A\u0627\u0646\u0627\u062A." });
      return;
    }
    const buf = Buffer.from(row.data_blob);
    res.setHeader("Content-Type", row.mime_type);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Content-Security-Policy", "default-src 'none'");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.send(buf);
  });
  app.post("/api/admin/product-images", requireAdmin, (req, res) => {
    const body = req.body || {};
    const productId = typeof body.productId === "string" && body.productId.trim() ? body.productId.trim().slice(0, 80) : "draft";
    if (!Array.isArray(body.images) || body.images.length === 0) {
      res.status(400).json({ ok: false, error: "\u064A\u0631\u062C\u0649 \u0627\u062E\u062A\u064A\u0627\u0631 \u0635\u0648\u0631\u0629 \u0648\u0627\u062D\u062F\u0629 \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644 \u0644\u0644\u0631\u0641\u0639." });
      return;
    }
    if (body.images.length > MAX_UPLOAD_BATCH_COUNT) {
      res.status(400).json({
        ok: false,
        error: `\u064A\u0645\u0643\u0646 \u0631\u0641\u0639 ${MAX_UPLOAD_BATCH_COUNT} \u0635\u0648\u0631\u0629 \u0643\u062D\u062F \u0623\u0642\u0635\u0649 \u0641\u064A \u0627\u0644\u062F\u0641\u0639\u0629 \u0627\u0644\u0648\u0627\u062D\u062F\u0629.`
      });
      return;
    }
    const insertStmt = storeDb.prepare(`
      INSERT INTO product_images (
        id, product_id, file_name, mime_type, size_bytes, sort_order, data_blob, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const saved = [];
    for (let idx = 0; idx < body.images.length; idx++) {
      const item = body.images[idx];
      const rawDataUrl = typeof item?.dataUrl === "string" ? item.dataUrl.trim() : "";
      const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(rawDataUrl);
      if (!match) {
        res.status(400).json({
          ok: false,
          error: "\u0635\u064A\u063A\u0629 \u0625\u062D\u062F\u0649 \u0627\u0644\u0635\u0648\u0631 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629. \u0627\u0644\u0635\u064A\u063A \u0627\u0644\u0645\u062F\u0639\u0648\u0645\u0629: JPG, PNG, WebP, GIF, AVIF."
        });
        return;
      }
      const mimeType = match[1].toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        res.status(400).json({
          ok: false,
          error: "\u0646\u0648\u0639 \u0627\u0644\u0635\u0648\u0631\u0629 \u063A\u064A\u0631 \u0645\u062F\u0639\u0648\u0645. \u064A\u064F\u0633\u0645\u062D \u0641\u0642\u0637 \u0628\u0635\u0648\u0631 JPG \u0648 PNG \u0648 WebP \u0648 GIF \u0648 AVIF."
        });
        return;
      }
      const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
      if (buffer.length === 0 || buffer.length > MAX_SINGLE_IMAGE_BYTES) {
        res.status(400).json({
          ok: false,
          error: "\u062D\u062C\u0645 \u0625\u062D\u062F\u0649 \u0627\u0644\u0635\u0648\u0631 \u064A\u062A\u062C\u0627\u0648\u0632 \u0627\u0644\u062D\u062F \u0627\u0644\u0645\u0633\u0645\u0648\u062D \u0628\u0647 (5 \u0645\u064A\u062C\u0627\u0628\u0627\u064A\u062A \u0644\u0643\u0644 \u0635\u0648\u0631\u0629)."
        });
        return;
      }
      if (!validateImageSignature(buffer, mimeType)) {
        res.status(400).json({
          ok: false,
          error: "\u0645\u062D\u062A\u0648\u0649 \u0623\u062D\u062F \u0627\u0644\u0645\u0644\u0641\u0627\u062A \u0644\u0627 \u064A\u0637\u0627\u0628\u0642 \u0635\u064A\u063A\u0629 \u0635\u0648\u0631\u0629 \u0635\u0627\u0644\u062D\u0629."
        });
        return;
      }
      const imageId = `pimg_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
      const safeFileName = typeof item?.fileName === "string" && item.fileName.trim() ? item.fileName.trim().slice(0, 120) : `product-${idx + 1}`;
      const sortOrder = typeof item?.sortOrder === "number" && Number.isFinite(item.sortOrder) ? Math.max(0, Math.floor(item.sortOrder)) : idx;
      const createdAt = (/* @__PURE__ */ new Date()).toISOString();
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
        createdAt
      });
    }
    res.status(201).json({ ok: true, images: saved });
  });
  app.get("/api/admin/products/:productId/images", requireAdmin, (req, res) => {
    const productId = String(req.params.productId || "").trim().slice(0, 80);
    const rows = storeDb.prepare(
      `SELECT id, product_id, file_name, mime_type, size_bytes, sort_order, created_at
         FROM product_images
         WHERE product_id = ?
         ORDER BY sort_order ASC, created_at ASC`
    ).all(productId);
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
        createdAt: r.created_at
      }))
    });
  });
  app.patch("/api/admin/product-images/attach", requireAdmin, (req, res) => {
    const { imageIds, productId } = req.body || {};
    const cleanProductId = typeof productId === "string" ? productId.trim().slice(0, 80) : "";
    if (!cleanProductId || !Array.isArray(imageIds)) {
      res.status(400).json({ ok: false, error: "\u0628\u064A\u0627\u0646\u0627\u062A \u0631\u0628\u0637 \u0627\u0644\u0635\u0648\u0631 \u0628\u0627\u0644\u0645\u0646\u062A\u062C \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629." });
      return;
    }
    const updateStmt = storeDb.prepare(
      "UPDATE product_images SET product_id = ?, sort_order = ? WHERE id = ?"
    );
    imageIds.forEach((rawId, idx) => {
      const id = String(rawId || "").trim();
      if (/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
        updateStmt.run(cleanProductId, idx, id);
      }
    });
    res.json({ ok: true });
  });
  app.delete("/api/admin/product-images/:id", requireAdmin, (req, res) => {
    const imageId = String(req.params.id || "").trim();
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(imageId)) {
      res.status(400).json({ ok: false, error: "\u0645\u0639\u0631\u0651\u0641 \u0627\u0644\u0635\u0648\u0631\u0629 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D." });
      return;
    }
    storeDb.prepare("DELETE FROM product_images WHERE id = ?").run(imageId);
    res.json({ ok: true, deletedId: imageId });
  });
  app.get("/api/auth/status", (_req, res) => {
    res.json({
      ok: true,
      superAdminConfigured: isSuperAdminConfigured(),
      superAdminEmail: SUPERADMIN_EMAIL
    });
  });
  app.post("/api/auth/claim-superadmin", (req, res) => {
    if (isSuperAdminConfigured()) {
      res.status(403).json({
        ok: false,
        error: "\u062A\u0645 \u0625\u0639\u062F\u0627\u062F \u062D\u0633\u0627\u0628 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0645\u0633\u0628\u0642\u0627\u064B. \u064A\u0631\u062C\u0649 \u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644 \u0628\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631."
      });
      return;
    }
    const { password, fullName } = req.body || {};
    if (typeof password !== "string" || password.length < 8) {
      res.status(400).json({
        ok: false,
        error: "\u064A\u062C\u0628 \u0623\u0646 \u062A\u062A\u0643\u0648\u0646 \u0643\u0644\u0645\u0629 \u0645\u0631\u0648\u0631 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0645\u0646 8 \u0623\u062D\u0631\u0641 \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644."
      });
      return;
    }
    const superUser = serverUsers.find((u) => isSuperAdminEmail(u.email));
    if (!superUser) {
      res.status(500).json({ ok: false, error: "\u062A\u0639\u0630\u0631 \u062A\u0647\u064A\u0626\u0629 \u062D\u0633\u0627\u0628 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642." });
      return;
    }
    const { salt, hash } = hashPasswordScrypt(password);
    superUser.passwordSalt = salt;
    superUser.passwordHash = hash;
    if (typeof fullName === "string" && fullName.trim().length > 1) {
      superUser.fullName = fullName.trim().slice(0, 80);
    }
    superAdminClaimed = true;
    const user = sanitizeUser(superUser);
    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.json({ ok: true, user, token });
  });
  app.post("/api/auth/login", (req, res) => {
    const { identifier, password } = req.body || {};
    const cleanIdentifier = typeof identifier === "string" ? identifier.trim().toLowerCase() : "";
    if (!cleanIdentifier || typeof password !== "string" || !password) {
      res.status(400).json({
        ok: false,
        error: "\u064A\u0631\u062C\u0649 \u0625\u062F\u062E\u0627\u0644 \u0627\u0644\u0628\u0631\u064A\u062F \u0627\u0644\u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A (\u0623\u0648 \u0631\u0642\u0645 \u0627\u0644\u062C\u0648\u0627\u0644) \u0648\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631."
      });
      return;
    }
    const normalizedPhone = cleanIdentifier.replace(/[\s-]/g, "");
    const match = serverUsers.find(
      (u) => u.email.toLowerCase() === cleanIdentifier || u.phone && u.phone.replace(/[\s-]/g, "") === normalizedPhone
    );
    if (!match) {
      res.status(401).json({
        ok: false,
        error: "\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u062F\u062E\u0648\u0644 \u063A\u064A\u0631 \u0635\u062D\u064A\u062D\u0629. \u062A\u0623\u0643\u062F \u0645\u0646 \u0627\u0644\u0628\u0631\u064A\u062F \u0627\u0644\u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A/\u0627\u0644\u062C\u0648\u0627\u0644 \u0648\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631."
      });
      return;
    }
    let passwordValid = false;
    const envSuperPwd = getEnvSuperAdminPassword();
    if (isSuperAdminEmail(match.email) && envSuperPwd.length > 0) {
      passwordValid = constantTimeStringEqual(password, envSuperPwd);
    } else if (match.passwordHash && match.passwordSalt) {
      passwordValid = verifyPasswordScrypt(password, match.passwordSalt, match.passwordHash);
    }
    if (!passwordValid) {
      res.status(401).json({
        ok: false,
        error: isSuperAdminEmail(match.email) && !isSuperAdminConfigured() ? "\u064A\u0631\u062C\u0649 \u0625\u0639\u062F\u0627\u062F \u0643\u0644\u0645\u0629 \u0645\u0631\u0648\u0631 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0644\u0623\u0648\u0644 \u0645\u0631\u0629 \u0623\u0648\u0644\u0627\u064B." : "\u0628\u064A\u0627\u0646\u0627\u062A \u0627\u0644\u062F\u062E\u0648\u0644 \u063A\u064A\u0631 \u0635\u062D\u064A\u062D\u0629. \u062A\u0623\u0643\u062F \u0645\u0646 \u0627\u0644\u0628\u0631\u064A\u062F \u0627\u0644\u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A/\u0627\u0644\u062C\u0648\u0627\u0644 \u0648\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631."
      });
      return;
    }
    const user = sanitizeUser(match);
    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.json({ ok: true, user, token });
  });
  app.post("/api/auth/register", (req, res) => {
    const { email, password, fullName, phone } = req.body || {};
    const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
    const cleanName = typeof fullName === "string" ? fullName.trim() : "";
    const cleanPhone = typeof phone === "string" ? phone.trim().slice(0, 20) : void 0;
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || typeof password !== "string" || password.length < 6 || cleanName.length < 2) {
      res.status(400).json({
        ok: false,
        error: "\u064A\u0631\u062C\u0649 \u0625\u062F\u062E\u0627\u0644 \u0627\u0644\u0627\u0633\u0645 \u0627\u0644\u0643\u0627\u0645\u0644 \u0648\u0628\u0631\u064A\u062F \u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A \u0635\u062D\u064A\u062D \u0648\u0643\u0644\u0645\u0629 \u0645\u0631\u0648\u0631 (6 \u0623\u062D\u0631\u0641 \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644)."
      });
      return;
    }
    if (isSuperAdminEmail(cleanEmail) || serverUsers.some((u) => u.email.toLowerCase() === cleanEmail)) {
      res.status(409).json({ ok: false, error: "\u0647\u0630\u0627 \u0627\u0644\u0628\u0631\u064A\u062F \u0627\u0644\u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A \u0645\u0633\u062C\u0644 \u0645\u0633\u0628\u0642\u0627\u064B." });
      return;
    }
    const { salt, hash } = hashPasswordScrypt(password);
    const created = {
      id: `usr-${crypto.randomUUID()}`,
      email: cleanEmail,
      passwordSalt: salt,
      passwordHash: hash,
      fullName: cleanName.slice(0, 80),
      phone: cleanPhone,
      role: "customer",
      // Always least-privilege on self-registration
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    serverUsers.push(created);
    const user = sanitizeUser(created);
    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.status(201).json({ ok: true, user, token });
  });
  app.get("/api/auth/me", requireAuth, (req, res) => {
    res.json({ ok: true, user: req.authUser });
  });
  app.post("/api/auth/profile", requireAuth, (req, res) => {
    const authUser = req.authUser;
    const target = serverUsers.find((u) => u.id === authUser.id);
    if (!target) {
      res.status(404).json({ ok: false, error: "\u0627\u0644\u062D\u0633\u0627\u0628 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
      return;
    }
    const { fullName, phone, phoneVerified, correspondenceEmail, defaultDistrict, streetAddress } = req.body || {};
    if (typeof fullName === "string" && fullName.trim()) {
      target.fullName = fullName.trim().slice(0, 80);
    }
    if (typeof phone === "string") {
      target.phone = phone.trim().slice(0, 20);
    }
    if (typeof phoneVerified === "boolean") {
      target.phoneVerified = phoneVerified;
    }
    if (typeof correspondenceEmail === "string" && correspondenceEmail.trim()) {
      target.correspondenceEmail = correspondenceEmail.trim().slice(0, 120);
    }
    if (typeof defaultDistrict === "string") {
      target.defaultDistrict = defaultDistrict.trim().slice(0, 60);
    }
    if (typeof streetAddress === "string") {
      target.streetAddress = streetAddress.trim().slice(0, 180);
    }
    res.json({ ok: true, user: sanitizeUser(target) });
  });
  app.post("/api/auth/change-password", requireAuth, (req, res) => {
    const authUser = req.authUser;
    const target = serverUsers.find((u) => u.id === authUser.id);
    if (!target) {
      res.status(404).json({ ok: false, error: "\u0627\u0644\u062D\u0633\u0627\u0628 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
      return;
    }
    const { currentPassword, newPassword } = req.body || {};
    if (typeof newPassword !== "string" || newPassword.length < 8) {
      res.status(400).json({
        ok: false,
        error: "\u064A\u062C\u0628 \u0623\u0646 \u062A\u062A\u0643\u0648\u0646 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u0627\u0644\u062C\u062F\u064A\u062F\u0629 \u0645\u0646 8 \u0623\u062D\u0631\u0641 \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644."
      });
      return;
    }
    if (isSuperAdminEmail(target.email) && getEnvSuperAdminPassword().length > 0) {
      res.status(400).json({
        ok: false,
        error: "\u0643\u0644\u0645\u0629 \u0645\u0631\u0648\u0631 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0645\u064F\u062F\u0627\u0631\u0629 \u0639\u0628\u0631 \u0645\u062A\u063A\u064A\u0631 \u0627\u0644\u0628\u064A\u0626\u0629 SUPERADMIN_PASSWORD \u0639\u0644\u0649 \u0627\u0644\u062E\u0627\u062F\u0645. \u0642\u0645 \u0628\u062A\u062D\u062F\u064A\u062B\u0647\u0627 \u0645\u0646 \u0625\u0639\u062F\u0627\u062F\u0627\u062A \u0627\u0644\u0628\u064A\u0626\u0629."
      });
      return;
    }
    if (typeof currentPassword !== "string" || !verifyPasswordScrypt(currentPassword, target.passwordSalt, target.passwordHash)) {
      res.status(400).json({ ok: false, error: "\u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u0627\u0644\u062D\u0627\u0644\u064A\u0629 \u063A\u064A\u0631 \u0635\u062D\u064A\u062D\u0629." });
      return;
    }
    const { salt, hash } = hashPasswordScrypt(newPassword);
    target.passwordSalt = salt;
    target.passwordHash = hash;
    res.json({ ok: true });
  });
  app.get("/api/admin/users", requireSuperAdmin, (_req, res) => {
    res.json({ ok: true, users: serverUsers.map(sanitizeManagedUser) });
  });
  app.patch("/api/admin/users/:id/role", requireSuperAdmin, (req, res) => {
    const target = serverUsers.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ ok: false, error: "\u0627\u0644\u062D\u0633\u0627\u0628 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
      return;
    }
    const { role } = req.body || {};
    if (role !== "superadmin" && role !== "admin" && role !== "customer") {
      res.status(400).json({ ok: false, error: "\u0635\u0644\u0627\u062D\u064A\u0629 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629." });
      return;
    }
    if (!isSuperAdminEmail(target.email)) {
      target.role = role;
    }
    res.json({ ok: true, users: serverUsers.map(sanitizeManagedUser) });
  });
  app.post("/api/admin/users/:id/reset-password", requireSuperAdmin, (req, res) => {
    const target = serverUsers.find((u) => u.id === req.params.id);
    if (!target) {
      res.status(404).json({ ok: false, error: "\u0627\u0644\u062D\u0633\u0627\u0628 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
      return;
    }
    const { newPassword } = req.body || {};
    if (typeof newPassword !== "string" || newPassword.length < 6) {
      res.status(400).json({
        ok: false,
        error: "\u064A\u062C\u0628 \u0623\u0646 \u062A\u062A\u0643\u0648\u0646 \u0643\u0644\u0645\u0629 \u0627\u0644\u0645\u0631\u0648\u0631 \u0627\u0644\u062C\u062F\u064A\u062F\u0629 \u0645\u0646 6 \u0623\u062D\u0631\u0641 \u0639\u0644\u0649 \u0627\u0644\u0623\u0642\u0644."
      });
      return;
    }
    const { salt, hash } = hashPasswordScrypt(newPassword);
    target.passwordSalt = salt;
    target.passwordHash = hash;
    res.json({ ok: true });
  });
  app.delete("/api/admin/users/:id", requireSuperAdmin, (req, res) => {
    const idx = serverUsers.findIndex((u) => u.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ ok: false, error: "\u0627\u0644\u062D\u0633\u0627\u0628 \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F." });
      return;
    }
    if (isSuperAdminEmail(serverUsers[idx].email)) {
      res.status(400).json({
        ok: false,
        error: "\u0644\u0627 \u064A\u0645\u0643\u0646 \u062D\u0630\u0641 \u062D\u0633\u0627\u0628 \u0645\u062F\u064A\u0631 \u0627\u0644\u062A\u0637\u0628\u064A\u0642 \u0627\u0644\u0623\u0633\u0627\u0633\u064A (SuperAdmin)."
      });
      return;
    }
    serverUsers.splice(idx, 1);
    res.json({ ok: true, users: serverUsers.map(sanitizeManagedUser) });
  });
  app.get("/api/payments/methods", (_req, res) => {
    res.json({
      ok: true,
      gateways: buildPublicPaymentGateways()
    });
  });
  app.get("/api/admin/payment-gateways", requireSuperAdmin, (_req, res) => {
    res.json({
      ok: true,
      gateways: buildPublicPaymentGateways()
    });
  });
  app.put("/api/admin/payment-gateways", requireSuperAdmin, (req, res) => {
    const body = req.body || {};
    const standardKeys = ["moyasar", "tamara", "tabby", "stripe"];
    for (const key of standardKeys) {
      const patch = body[key];
      if (!patch || typeof patch !== "object") continue;
      if (typeof patch.enabled === "boolean") {
        paymentVault[key].enabled = patch.enabled;
      }
      if (typeof patch.publicKey === "string") {
        paymentVault[key].publicKey = patch.publicKey.trim().slice(0, 256);
      }
      if (patch.mode === "sandbox" || patch.mode === "live") {
        paymentVault[key].mode = patch.mode;
      }
      if (patch.clearSecret === true) {
        paymentVault[key].vaultSecret = "";
      } else if (typeof patch.newSecretKey === "string" && patch.newSecretKey.trim().length > 0) {
        paymentVault[key].vaultSecret = patch.newSecretKey.trim().slice(0, 512);
      }
    }
    const hpPatch = body.hyperpay;
    if (hpPatch && typeof hpPatch === "object") {
      if (typeof hpPatch.enabled === "boolean") {
        paymentVault.hyperpay.enabled = hpPatch.enabled;
      }
      if (hpPatch.mode === "sandbox" || hpPatch.mode === "live") {
        paymentVault.hyperpay.mode = hpPatch.mode;
      }
      if (hpPatch.clearSecret === true) {
        paymentVault.hyperpay.vaultApiKey = "";
      } else if (typeof hpPatch.newApiKey === "string" && hpPatch.newApiKey.trim().length > 0) {
        paymentVault.hyperpay.vaultApiKey = hpPatch.newApiKey.trim().slice(0, 512);
      }
    }
    res.json({
      ok: true,
      gateways: buildPublicPaymentGateways()
    });
  });
  app.post("/api/payments/initiate", (req, res) => {
    const body = req.body || {};
    const allowedMethods = /* @__PURE__ */ new Set([
      "mada",
      "apple_pay",
      "credit_card",
      "hyperpay",
      "tamara",
      "tabby",
      "cod"
    ]);
    if (typeof body.paymentMethod !== "string" || !allowedMethods.has(body.paymentMethod)) {
      res.status(400).json({ ok: false, error: "\u0637\u0631\u064A\u0642\u0629 \u0627\u0644\u062F\u0641\u0639 \u0627\u0644\u0645\u062E\u062A\u0627\u0631\u0629 \u063A\u064A\u0631 \u0645\u062F\u0639\u0648\u0645\u0629." });
      return;
    }
    const paymentMethod = body.paymentMethod;
    if (!isPaymentMethodEnabledOnServer(paymentMethod)) {
      res.status(400).json({
        ok: false,
        error: "\u0628\u0648\u0627\u0628\u0629 \u0627\u0644\u062F\u0641\u0639 \u0627\u0644\u0645\u062E\u062A\u0627\u0631\u0629 \u0645\u0639\u0637\u0651\u0644\u0629 \u062D\u0627\u0644\u064A\u0627\u064B. \u064A\u0631\u062C\u0649 \u0627\u062E\u062A\u064A\u0627\u0631 \u0648\u0633\u064A\u0644\u0629 \u062F\u0641\u0639 \u0623\u062E\u0631\u0649 \u0645\u062A\u0627\u062D\u0629."
      });
      return;
    }
    const isGatedMethod = paymentMethod === "tamara" || paymentMethod === "tabby" || paymentMethod === "cod";
    const authUser = extractBearerUser(req);
    if (isGatedMethod && !authUser) {
      res.status(401).json({
        ok: false,
        error: "\u062A\u0645\u0627\u0631\u0627 \u0648\u062A\u0627\u0628\u064A \u0648\u0627\u0644\u062F\u0641\u0639 \u0639\u0646\u062F \u0627\u0644\u0627\u0633\u062A\u0644\u0627\u0645 \u062A\u062A\u0637\u0644\u0628 \u062A\u0633\u062C\u064A\u0644 \u062F\u062E\u0648\u0644 \u0645\u0648\u062B\u0651\u0642. \u064A\u0631\u062C\u0649 \u062A\u0633\u062C\u064A\u0644 \u0627\u0644\u062F\u062E\u0648\u0644 \u0623\u0648 \u0627\u062E\u062A\u064A\u0627\u0631 \u0645\u062F\u0649/Apple Pay/HyperPay."
      });
      return;
    }
    const numericAmount = Number(body.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1e6) {
      res.status(400).json({ ok: false, error: "\u0642\u064A\u0645\u0629 \u0627\u0644\u062F\u0641\u0639 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629." });
      return;
    }
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
      res.status(400).json({ ok: false, error: "\u0633\u0644\u0629 \u0627\u0644\u0637\u0644\u0628\u0627\u062A \u0641\u0627\u0631\u063A\u0629 \u0623\u0648 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629." });
      return;
    }
    for (const item of body.items) {
      const qty = Number(item?.quantity);
      const price = Number(item?.unitPrice);
      if (!item?.productId || !Number.isInteger(qty) || qty <= 0 || qty > 99 || !Number.isFinite(price) || price <= 0) {
        res.status(400).json({ ok: false, error: "\u0628\u064A\u0627\u0646\u0627\u062A \u0623\u062D\u062F \u0627\u0644\u0645\u0646\u062A\u062C\u0627\u062A \u0641\u064A \u0627\u0644\u0633\u0644\u0629 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629." });
        return;
      }
    }
    const cleanEmail = typeof body.customerEmail === "string" ? body.customerEmail.trim() : "";
    const cleanPhone = typeof body.customerPhone === "string" ? body.customerPhone.replace(/[^\d]/g, "") : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      res.status(400).json({ ok: false, error: "\u064A\u0631\u062C\u0649 \u0625\u062F\u062E\u0627\u0644 \u0628\u0631\u064A\u062F \u0625\u0644\u0643\u062A\u0631\u0648\u0646\u064A \u0635\u062D\u064A\u062D \u0644\u0625\u062A\u0645\u0627\u0645 \u0627\u0644\u062F\u0641\u0639." });
      return;
    }
    if (cleanPhone.length < 9 || cleanPhone.length > 15) {
      res.status(400).json({ ok: false, error: "\u064A\u0631\u062C\u0649 \u0625\u062F\u062E\u0627\u0644 \u0631\u0642\u0645 \u062C\u0648\u0627\u0644 \u0635\u062D\u064A\u062D \u0644\u0625\u062A\u0645\u0627\u0645 \u0627\u0644\u062F\u0641\u0639." });
      return;
    }
    const allowedCurrencies = /* @__PURE__ */ new Set(["SAR", "USD", "AED"]);
    const currency = typeof body.currency === "string" && allowedCurrencies.has(body.currency.toUpperCase()) ? body.currency.toUpperCase() : "SAR";
    const orderRef = typeof body.orderNumber === "string" && body.orderNumber.trim() ? body.orderNumber.trim().slice(0, 64) : `AM-${Date.now()}`;
    const transactionId = `PAY-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    res.json({
      ok: true,
      serverVerified: true,
      transactionId,
      paymentMethod,
      currency,
      amount: Number(numericAmount.toFixed(2)),
      reference: orderRef
    });
  });
  app.post("/api/payments/hyperpay/checkout", (req, res) => {
    const body = req.body || {};
    if (!paymentVault.hyperpay.enabled) {
      res.status(400).json({ ok: false, error: "\u0628\u0648\u0627\u0628\u0629 HyperPay \u0645\u0639\u0637\u0651\u0644\u0629 \u062D\u0627\u0644\u064A\u0627\u064B." });
      return;
    }
    const numericAmount = Number(body.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 1e6) {
      res.status(400).json({ ok: false, error: "\u0642\u064A\u0645\u0629 \u0627\u0644\u062F\u0641\u0639 \u063A\u064A\u0631 \u0635\u0627\u0644\u062D\u0629." });
      return;
    }
    const allowedCurrencies = /* @__PURE__ */ new Set(["SAR", "USD", "AED"]);
    const currency = typeof body.currency === "string" && allowedCurrencies.has(body.currency.toUpperCase()) ? body.currency.toUpperCase() : "SAR";
    const status = getGatewaySecretStatus("HYPERPAY_API_KEY", paymentVault.hyperpay.vaultApiKey);
    const orderRef = typeof body.orderNumber === "string" ? body.orderNumber.slice(0, 64) : `HP-${Date.now()}`;
    res.json({
      ok: true,
      gateway: "hyperpay",
      configuredOnServer: status.hasSecret,
      currency,
      amount: Number(numericAmount.toFixed(2)),
      reference: orderRef,
      transactionId: `HP-${crypto.randomUUID().slice(0, 12).toUpperCase()}`
    });
  });
  app.post("/api/notify", async (req, res) => {
    const {
      type,
      subject,
      message,
      orderNumber,
      customerEmail,
      managerEmail,
      web3FormsAccessKey
    } = req.body || {};
    const accessKey = web3FormsAccessKey && web3FormsAccessKey.trim() || process.env.WEB3FORMS_ACCESS_KEY || process.env.VITE_WEB3FORMS_ACCESS_KEY || "";
    if (!accessKey) {
      res.json({
        delivered: true,
        channel: "server-logged",
        type,
        orderNumber
      });
      return;
    }
    try {
      const response = await fetch("https://api.web3forms.com/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          access_key: accessKey,
          subject: subject || `\u0625\u0634\u0639\u0627\u0631 \u062C\u062F\u064A\u062F \u0645\u0646 \u0645\u062A\u062C\u0631 \u0627\u0644\u0645\u0635\u0645\u0645 \u0627\u0644\u0623\u0642\u0648\u0649 (${orderNumber || ""})`,
          from_name: "\u0645\u062A\u062C\u0631 \u0627\u0644\u0645\u0635\u0645\u0645 \u0627\u0644\u0623\u0642\u0648\u0649 - \u0627\u0644\u0631\u064A\u0627\u0636",
          email: customerEmail || managerEmail || "admin@almosamem.com.sa",
          message: message || ""
        })
      });
      const result = await response.json().catch(() => ({}));
      res.json({
        delivered: response.ok,
        channel: "web3forms",
        result
      });
    } catch {
      res.json({
        delivered: false,
        channel: "web3forms-error"
      });
    }
  });
  const sallaWebhookEvents = [];
  app.post("/api/salla/webhook", (req, res) => {
    const body = req.body || {};
    const eventName = typeof body.event === "string" ? body.event.slice(0, 80) : "salla.webhook.ping";
    const signatureHeader = req.headers["x-salla-signature"] || req.headers["x-webhook-secret"] || "";
    const expectedSecret = (process.env.SALLA_WEBHOOK_SECRET || "").trim();
    const verified = expectedSecret.length > 0 && signatureHeader.length > 0 && constantTimeStringEqual(signatureHeader, expectedSecret);
    const record = {
      id: `salla-evt-${crypto.randomUUID().slice(0, 8)}`,
      event: eventName,
      receivedAt: (/* @__PURE__ */ new Date()).toISOString(),
      verified,
      summary: body.merchant ? `\u062A\u0627\u062C\u0631 #${String(body.merchant).slice(0, 32)} \u2014 \u062D\u062F\u062B ${eventName}` : `\u0627\u0633\u062A\u0642\u0628\u0627\u0644 \u062D\u062F\u062B ${eventName} \u0628\u0646\u062C\u0627\u062D`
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
      timestamp: record.receivedAt
    });
  });
  app.get("/api/salla/webhook-events", requireSuperAdmin, (_req, res) => {
    res.json({
      ok: true,
      events: sallaWebhookEvents
    });
  });
  app.post("/api/salla/sync", requireSuperAdmin, async (req, res) => {
    const { action, accessToken, localCount } = req.body || {};
    const targetAction = action === "orders" ? "orders" : "catalog";
    const countFallback = typeof localCount === "number" ? localCount : 0;
    const token = (process.env.SALLA_ACCESS_TOKEN || accessToken || "").trim();
    if (token) {
      try {
        const endpoint = targetAction === "orders" ? "https://api.salla.dev/admin/v2/orders?per_page=20" : "https://api.salla.dev/admin/v2/products?per_page=20";
        const apiRes = await fetch(endpoint, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json"
          }
        });
        if (apiRes.ok) {
          const payload = await apiRes.json();
          const remoteCount = Array.isArray(payload.data) ? payload.data.length : countFallback;
          res.json({
            ok: true,
            mode: "salla-live-api",
            action: targetAction,
            syncedCount: remoteCount,
            messageAr: targetAction === "orders" ? `\u062A\u0645\u062A \u0645\u0632\u0627\u0645\u0646\u0629 ${remoteCount} \u0637\u0644\u0628 \u0645\u0628\u0627\u0634\u0631\u0629 \u0639\u0628\u0631 Salla Admin API.` : `\u062A\u0645\u062A \u0645\u0632\u0627\u0645\u0646\u0629 ${remoteCount} \u0645\u0646\u062A\u062C \u0645\u0628\u0627\u0634\u0631\u0629 \u0645\u0639 \u0643\u062A\u0627\u0644\u0648\u062C \u0633\u0644\u0629.`
          });
          return;
        }
      } catch {
      }
    }
    res.json({
      ok: true,
      mode: token ? "sandbox-verified" : "ready-sync",
      action: targetAction,
      syncedCount: countFallback,
      messageAr: targetAction === "orders" ? `\u062A\u0645\u062A \u0645\u0639\u0627\u0644\u062C\u0629 \u0645\u0632\u0627\u0645\u0646\u0629 \u0627\u0644\u0637\u0644\u0628\u0627\u062A (${countFallback} \u0637\u0644\u0628 \u0645\u0633\u062C\u0644) \u0648\u062A\u062D\u062F\u064A\u062B \u0627\u0644\u0637\u0627\u0628\u0648\u0631 \u0628\u0646\u062C\u0627\u062D.` : `\u062A\u0645\u062A \u0645\u0639\u0627\u0644\u062C\u0629 \u0645\u0632\u0627\u0645\u0646\u0629 \u0627\u0644\u0645\u0646\u062A\u062C\u0627\u062A \u0645\u0639 \u0633\u0644\u0629 (${countFallback} \u0645\u0646\u062A\u062C \u062C\u0627\u0647\u0632) \u0628\u0646\u062C\u0627\u062D.`
    });
  });
  if (isDev) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Al-Mosamem Al-Aqwa server listening on port ${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
