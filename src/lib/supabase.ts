import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser, ManagedUserRecord, UserRole } from '../types/store';
import { isAdminEmail, isSuperAdminEmail, SUPERADMIN_EMAIL } from '../utils/commerce';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    supabaseUrl.startsWith('http') &&
    supabaseAnonKey.length > 10
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        persistSession: false,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

// Actively purge any legacy insecure browser storage keys from earlier builds
const LEGACY_STORAGE_KEYS = ['almosamem_auth_user_v1', 'almosamem_local_users_v2'];
if (typeof window !== 'undefined') {
  try {
    for (const legacyKey of LEGACY_STORAGE_KEYS) {
      window.localStorage.removeItem(legacyKey);
    }
  } catch {
    // ignore storage access restrictions
  }
}

// Signed session token kept strictly in JavaScript memory (never localStorage or sessionStorage)
let memoryAccessToken: string | null = null;
let memoryCurrentUser: AuthUser | null = null;

export function getAuthHeaders(): Record<string, string> {
  return memoryAccessToken ? { Authorization: `Bearer ${memoryAccessToken}` } : {};
}

function setMemorySession(token: string | null, user: AuthUser | null): void {
  memoryAccessToken = token;
  memoryCurrentUser = user;
}

function resolveUserRole(email: string, storedRole?: UserRole): UserRole {
  if (isSuperAdminEmail(email)) return 'superadmin';
  if (storedRole === 'superadmin' || storedRole === 'admin' || storedRole === 'customer') {
    return storedRole;
  }
  return isAdminEmail(email) ? 'admin' : 'customer';
}

export async function getAuthStatus(): Promise<{
  superAdminConfigured: boolean;
  superAdminEmail: string;
}> {
  try {
    const res = await fetch('/api/auth/status');
    if (res.ok) {
      const data = (await res.json()) as {
        superAdminConfigured?: boolean;
        superAdminEmail?: string;
      };
      return {
        superAdminConfigured: Boolean(data.superAdminConfigured),
        superAdminEmail: data.superAdminEmail || SUPERADMIN_EMAIL,
      };
    }
  } catch {
    // fallback if server unreachable
  }
  return {
    superAdminConfigured: true,
    superAdminEmail: SUPERADMIN_EMAIL,
  };
}

export async function claimInitialSuperAdmin(
  password: string,
  fullName?: string
): Promise<{ user?: AuthUser; error?: string }> {
  if (!password || password.length < 8) {
    return { error: 'يجب أن تتكون كلمة مرور مدير التطبيق من 8 أحرف على الأقل.' };
  }
  try {
    const res = await fetch('/api/auth/claim-superadmin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password, fullName }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      user?: AuthUser;
      token?: string;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.user || !data.token) {
      return { error: data.error || 'تعذر تفعيل حساب مدير التطبيق.' };
    }
    setMemorySession(data.token, data.user);
    return { user: data.user };
  } catch {
    return { error: 'تعذر الاتصال بالخادم لإعداد حساب مدير التطبيق.' };
  }
}

export async function getCurrentSessionUser(): Promise<AuthUser | null> {
  if (memoryAccessToken) {
    try {
      const res = await fetch('/api/auth/me', {
        headers: { ...getAuthHeaders() },
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; user?: AuthUser };
        if (data.ok && data.user) {
          memoryCurrentUser = data.user;
          return data.user;
        }
      }
      setMemorySession(null, null);
    } catch {
      return memoryCurrentUser;
    }
  }

  if (supabase) {
    try {
      const { data } = await supabase.auth.getSession();
      const supaUser = data.session?.user;
      if (supaUser && supaUser.email) {
        const storedRole = supaUser.user_metadata?.role as UserRole | undefined;
        const supaAuthUser: AuthUser = {
          id: supaUser.id,
          email: supaUser.email,
          fullName:
            (supaUser.user_metadata?.full_name as string | undefined) ||
            supaUser.email.split('@')[0],
          phone: supaUser.user_metadata?.phone as string | undefined,
          phoneVerified: Boolean(supaUser.user_metadata?.phone_verified),
          correspondenceEmail:
            (supaUser.user_metadata?.correspondence_email as string | undefined) || supaUser.email,
          defaultDistrict: supaUser.user_metadata?.default_district as string | undefined,
          streetAddress: supaUser.user_metadata?.street_address as string | undefined,
          role: resolveUserRole(supaUser.email, storedRole),
          provider: supaUser.app_metadata?.provider === 'google' ? 'google' : 'email',
        };
        setMemorySession(data.session?.access_token || null, supaAuthUser);
        return supaAuthUser;
      }
    } catch {
      // ignore
    }
  }

  return null;
}

export async function signInWithGoogleOAuth(): Promise<{
  user?: AuthUser;
  redirected?: boolean;
  error?: string;
}> {
  if (supabase) {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });
    if (error) {
      return { error: error.message };
    }
    return { redirected: true };
  }

  return {
    error:
      'تسجيل الدخول عبر جوجل يتطلب ربط Supabase OAuth. يرجى الدخول بالبريد الإلكتروني وكلمة المرور أو إنشاء حساب جديد.',
  };
}

export async function signInWithEmailPassword(
  emailOrPhone: string,
  password: string
): Promise<{ user?: AuthUser; error?: string }> {
  const cleanIdentifier = emailOrPhone.trim().toLowerCase();
  if (!cleanIdentifier || !password) {
    return { error: 'يرجى إدخال البريد الإلكتروني (أو رقم الجوال) وكلمة المرور.' };
  }

  // Primary: server-authoritative scrypt authentication returning signed Bearer token
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: cleanIdentifier, password }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      user?: AuthUser;
      token?: string;
      error?: string;
    };
    if (res.ok && data.ok && data.user && data.token) {
      setMemorySession(data.token, data.user);
      return { user: data.user };
    }
    if (res.status === 401 || res.status === 400) {
      // Optional Supabase Auth fallback if configured and server didn't match
      if (supabase && cleanIdentifier.includes('@')) {
        const { data: supaData, error: supaError } = await supabase.auth.signInWithPassword({
          email: cleanIdentifier,
          password,
        });
        if (!supaError && supaData.user?.email) {
          const storedRole = supaData.user.user_metadata?.role as UserRole | undefined;
          const user: AuthUser = {
            id: supaData.user.id,
            email: supaData.user.email,
            fullName:
              (supaData.user.user_metadata?.full_name as string | undefined) ||
              supaData.user.email.split('@')[0],
            phone: supaData.user.user_metadata?.phone as string | undefined,
            phoneVerified: Boolean(supaData.user.user_metadata?.phone_verified),
            correspondenceEmail:
              (supaData.user.user_metadata?.correspondence_email as string | undefined) ||
              supaData.user.email,
            defaultDistrict: supaData.user.user_metadata?.default_district as string | undefined,
            streetAddress: supaData.user.user_metadata?.street_address as string | undefined,
            role: resolveUserRole(supaData.user.email, storedRole),
            provider: 'email',
          };
          setMemorySession(supaData.session?.access_token || null, user);
          return { user };
        }
      }
      return {
        error:
          data.error ||
          'بيانات الدخول غير صحيحة. تأكد من البريد الإلكتروني/الجوال وكلمة المرور.',
      };
    }
  } catch {
    return { error: 'تعذر الاتصال بخادم المصادقة. يرجى المحاولة لاحقاً.' };
  }

  return { error: 'تعذر إتمام تسجيل الدخول. يرجى المحاولة مرة أخرى.' };
}

export async function signUpWithEmailPassword(params: {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
}): Promise<{ user?: AuthUser; error?: string }> {
  const cleanEmail = params.email.trim().toLowerCase();
  if (!cleanEmail || params.password.length < 6 || !params.fullName.trim()) {
    return { error: 'يرجى إدخال الاسم الكامل والبريد الإلكتروني وكلمة مرور (6 أحرف على الأقل).' };
  }

  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        password: params.password,
        fullName: params.fullName.trim(),
        phone: params.phone?.trim() || undefined,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      user?: AuthUser;
      token?: string;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.user || !data.token) {
      return { error: data.error || 'تعذر إنشاء الحساب.' };
    }
    setMemorySession(data.token, data.user);
    return { user: data.user };
  } catch {
    return { error: 'تعذر الاتصال بخادم التسجيل. يرجى المحاولة لاحقاً.' };
  }
}

export async function sendPasswordResetEmail(
  email: string
): Promise<{ ok: boolean; messageAr: string }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, messageAr: 'يرجى إدخال بريد إلكتروني صحيح.' };
  }

  if (supabase) {
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    if (error) {
      return { ok: false, messageAr: error.message };
    }
    return {
      ok: true,
      messageAr: 'تم إرسال رابط إعادة تعيين كلمة المرور إلى بريدك الإلكتروني بنجاح.',
    };
  }

  return {
    ok: true,
    messageAr:
      'إذا كان هذا البريد مسجلاً لدينا، فسيتم إرسال تعليمات استعادة كلمة المرور عبر الإدارة.',
  };
}

export async function signOutUser(): Promise<void> {
  setMemorySession(null, null);
  if (supabase) {
    try {
      await supabase.auth.signOut();
    } catch {
      // ignore
    }
  }
}

// ---------- Server-Authorized Profile & RBAC Management Helpers ----------

export async function listManagedUsers(): Promise<ManagedUserRecord[]> {
  try {
    const res = await fetch('/api/admin/users', {
      headers: { ...getAuthHeaders() },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; users?: ManagedUserRecord[] };
    return Array.isArray(data.users) ? data.users : [];
  } catch {
    return [];
  }
}

export async function updateManagedUserRole(
  userId: string,
  role: UserRole
): Promise<{ ok: boolean; users: ManagedUserRecord[]; error?: string }> {
  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ role }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      users?: ManagedUserRecord[];
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, users: await listManagedUsers(), error: data.error || 'تعذر تحديث الصلاحية.' };
    }
    return { ok: true, users: data.users || [] };
  } catch {
    return { ok: false, users: [], error: 'تعذر الاتصال بالخادم.' };
  }
}

export async function resetManagedUserPassword(
  userId: string,
  newPassword: string
): Promise<{ ok: boolean; error?: string }> {
  if (!newPassword || newPassword.length < 6) {
    return { ok: false, error: 'يجب أن تتكون كلمة المرور الجديدة من 6 أحرف على الأقل.' };
  }
  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({ newPassword }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'تعذر إعادة تعيين كلمة المرور.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم.' };
  }
}

export async function deleteManagedUser(userId: string): Promise<{
  ok: boolean;
  users: ManagedUserRecord[];
  error?: string;
}> {
  try {
    const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { ...getAuthHeaders() },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      users?: ManagedUserRecord[];
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        users: await listManagedUsers(),
        error: data.error || 'تعذر حذف الحساب.',
      };
    }
    return { ok: true, users: data.users || [] };
  } catch {
    return { ok: false, users: [], error: 'تعذر الاتصال بالخادم.' };
  }
}

export async function updateUserProfile(params: {
  userId: string;
  fullName?: string;
  phone?: string;
  phoneVerified?: boolean;
  correspondenceEmail?: string;
  defaultDistrict?: string;
  streetAddress?: string;
}): Promise<{ ok: boolean; user?: AuthUser; error?: string }> {
  try {
    const res = await fetch('/api/auth/profile', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        fullName: params.fullName,
        phone: params.phone,
        phoneVerified: params.phoneVerified,
        correspondenceEmail: params.correspondenceEmail,
        defaultDistrict: params.defaultDistrict,
        streetAddress: params.streetAddress,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      user?: AuthUser;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.user) {
      return { ok: false, error: data.error || 'تعذر تحديث بيانات الحساب.' };
    }
    memoryCurrentUser = data.user;
    return { ok: true, user: data.user };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم.' };
  }
}

export async function changeUserPassword(params: {
  userId: string;
  currentPassword: string;
  newPassword: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!params.newPassword || params.newPassword.length < 8) {
    return { ok: false, error: 'يجب أن تتكون كلمة المرور الجديدة من 8 أحرف على الأقل.' };
  }

  try {
    const res = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeaders(),
      },
      body: JSON.stringify({
        currentPassword: params.currentPassword,
        newPassword: params.newPassword,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'تعذر تغيير كلمة المرور.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم.' };
  }
}
