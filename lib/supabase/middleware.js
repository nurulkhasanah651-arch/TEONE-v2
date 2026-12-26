// Refresh Supabase session on every request (called from /middleware.js)
// Round 113: Fix loop — jangan redirect dari /auth/role-picker (butuh user logged-in)
// + whitelist public token routes (/invoice/, /tl-assign/)

import { createServerClient } from '@supabase/ssr';
import { NextResponse } from 'next/server';
import { BRAND_IDS, resolveBrandCode, supabaseEnvFor, isStorefrontHost } from '@/lib/brand-shared';

export async function updateSession(request) {
  let response = NextResponse.next({ request });

  const brandCode = request.headers.get('x-brand') || resolveBrandCode({ host: request.headers.get('host') });
  const brandEnv = supabaseEnvFor(brandCode);
  const supabase = createServerClient(
    brandEnv.url,
    brandEnv.anonKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Touch user — keeps session fresh
  const { data: { user } } = await supabase.auth.getUser();

  const path = request.nextUrl.pathname;

  // Storefront publik: domain etalase (travelingeropa.com / khasanahtravel.com)
  // root "/" diarahkan ke homepage etalase, bukan dashboard internal.
  const hostLower = (request.headers.get('host') || '').toLowerCase();
  // .com = etalase publik; .app (khasanahtravel.app) = internal/login. Pakai exact-match
  // isStorefrontHost (bukan includes longgar yg ikut menangkap .app).
  const isStorefront =
    isStorefrontHost(hostLower) ||
    request.nextUrl.searchParams.get('shop') === '1';
  if (path === '/' && isStorefront) {
    const url = request.nextUrl.clone();
    url.pathname = '/home';
    return NextResponse.rewrite(url);
  }

  // SEO — Redirect URL lama (situs WordPress/WooCommerce sebelumnya) ke halaman baru,
  // supaya ranking Google yang sudah terkumpul tidak hangus & pengunjung tidak nyasar
  // ke halaman login. Hanya di domain etalase publik.
  if (isStorefront) {
    let legacyDest = null;
    let legacyPermanent = true;
    if (path === '/blog' || path.startsWith('/blog/')) {
      legacyDest = '/'; legacyPermanent = false;            // blog belum ada lagi → sementara ke home
    } else if (
      path === '/shop' || path.startsWith('/shop/') ||
      path === '/open-trip' || path.startsWith('/open-trip/') ||
      path === '/product' || path.startsWith('/product/') ||
      path.startsWith('/product-category/') ||
      path.startsWith('/product-tag/') ||
      path.startsWith('/tag/')
    ) {
      legacyDest = '/trip';                                  // semua listing/produk lama → daftar trip
    }
    if (legacyDest) {
      const url = request.nextUrl.clone();
      url.pathname = legacyDest;
      url.search = '';
      return NextResponse.redirect(url, legacyPermanent ? 301 : 302);
    }
  }

  // Khasanah: form request lama diganti kalkulator Umroh Private. TEOne tetap memakai form lama.
  if (brandCode === 'khasanah' && path === '/request-private-trip') {
    const url = request.nextUrl.clone();
    url.pathname = '/request-trip';
    return NextResponse.redirect(url, 302);
  }

  // Multi-brand: user hanya boleh masuk brand-nya sendiri
  // (users.brand_id NULL = super admin, bebas akses semua brand)
  let brandMismatch = false;
  if (user) {
    const reqBrandId = BRAND_IDS[request.headers.get('x-brand')] || 1;
    const { data: profile } = await supabase
      .from('users').select('brand_id').eq('id', user.id).maybeSingle();
    if (profile && profile.brand_id != null && profile.brand_id !== reqBrandId) {
      brandMismatch = true;
    }
  }

  // Pages yang BUTUH user logged-in (jangan redirect away walaupun di /auth/*)
  const isLoggedInAuthPage = path === '/auth/role-picker';

  // Pages yang public buat semua orang (no auth needed)
  const isAuthPage = path === '/login' || path.startsWith('/auth');
  const isPublicAsset = path.startsWith('/_next') || path.startsWith('/favicon');
  const isPublicTokenRoute =
    path.startsWith('/invoice/') ||
    path.startsWith('/tl-assign/') ||
    path.startsWith('/visa/hasil/') ||
    path.startsWith('/visa/upload/') ||
    path.startsWith('/review/') ||
    path.startsWith('/tc/') ||                              // /tc/[token] Tour Confirmation publik (dikirim ke peserta)
    path === '/home' || path === '/masuk' || path === '/akun' || path.startsWith('/akun/') ||
    path === '/trip' || path.startsWith('/trip/') ||      // /trip storefront publik (BUKAN /trips internal)
    path === '/reset-password' ||                          // set password baru via link email (recovery)
    path === '/request-trip' || path === '/request-private-trip' ||  // form private trip publik
    path.startsWith('/checkout/') ||
    path.startsWith('/order/') ||
    path.startsWith('/r/');

  // Brand mismatch → tendang ke /login dengan pesan
  if (brandMismatch && path !== '/login') {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = '?error=brand';
    return NextResponse.redirect(url);
  }

  // Not logged in + trying to access protected route → /login
  if (!user && !isAuthPage && !isPublicAsset && !isPublicTokenRoute && path !== '/') {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  // Logged in + on /login page → /dashboard
  // (PENTING: hanya /login, BUKAN semua /auth/* — role-picker harus accessible)
  if (user && path === '/login' && !brandMismatch) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    return NextResponse.redirect(url);
  }

  return response;
}
