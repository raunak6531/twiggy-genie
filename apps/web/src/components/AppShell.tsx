'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Compass,
  LogOut,
  MessageSquare,
  Plus,
  Settings,
  ShoppingBag,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { wakeBackendWithBackoff } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useCart } from '@/lib/cart-context';
import { BrandMark, getInitials } from './BrandMark';
import { CartPanel } from './CartPanel';
import { OrderReceiptModal } from './OrderReceiptModal';

const NAV_ITEMS = [
  { href: '/', label: 'Genie', icon: Sparkles },
  { href: '/discover', label: 'Discover', icon: Compass },
  { href: '/orders', label: 'Orders', icon: ShoppingBag },
  { href: '/preferences', label: 'Preferences', icon: Settings },
] as const;

export function AppShell({
  children,
  showCartPanel = true,
  onNewChat,
}: {
  children: ReactNode;
  showCartPanel?: boolean;
  onNewChat?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, conversations, logout } = useAuth();
  const { cart, mobileCartOpen, setMobileCartOpen } = useCart();
  const [backendStatus, setBackendStatus] = useState<'checking' | 'online' | 'waking' | 'offline'>(
    'checking',
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const ok = await wakeBackendWithBackoff({
        signal: controller.signal,
        onWaking: () => {
          if (!controller.signal.aborted) setBackendStatus('waking');
        },
      });
      if (!controller.signal.aborted) {
        setBackendStatus(ok ? 'online' : 'offline');
      }
    })();
    return () => controller.abort();
  }, []);

  const handleNewChat = () => {
    if (onNewChat) {
      onNewChat();
    } else {
      router.push('/?new=1');
    }
  };

  const handleLogout = async () => {
    await logout();
    router.push('/login');
  };

  const isNavActive = (href: string) => {
    if (href === '/') return pathname === '/' || pathname === '/genie';
    if (href === '/discover') return pathname.startsWith('/discover') || pathname.startsWith('/restaurants');
    return pathname.startsWith(href);
  };

  return (
    <div className="flex min-h-screen bg-[#F2EFE7] text-[#252722]">
      {/* Desktop / Tablet Left Sidebar — Deep Evergreen */}
      <aside className="hidden w-[236px] shrink-0 flex-col bg-[#17241D] px-4 py-5 text-[#F2EFE7] md:flex">
        <Link href="/" className="px-2">
          <BrandMark className="h-6 w-6" />
        </Link>

        <button
          type="button"
          onClick={handleNewChat}
          className="mt-6 flex items-center justify-between rounded-xl border border-white/10 bg-[#203128] px-3 py-2.5 text-sm font-medium text-[#F2EFE7] transition duration-150 hover:bg-[#2A3F34]"
        >
          <span className="inline-flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#D9E1D5]" />
            New Chat
          </span>
          <span className="text-[10px] text-white/45">⌘K</span>
        </button>

        <nav className="mt-5 space-y-1" aria-label="Primary navigation">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = isNavActive(href);
            return (
              <Link
                key={href}
                href={href}
                className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition duration-150 ${
                  active
                    ? 'border border-[#C96D4D]/45 bg-[#C96D4D]/14 font-medium text-[#F2EFE7]'
                    : 'text-[#D9E1D5]/80 hover:bg-white/5 hover:text-[#F2EFE7]'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-[#C96D4D]' : 'text-[#D9E1D5]/65'}`} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>

        {user && conversations.length > 0 ? (
          <div className="mt-7 min-h-0 flex-1 overflow-y-auto">
            <p className="px-3 text-[10px] font-medium uppercase tracking-[0.14em] text-white/40">
              Recent Chats
            </p>
            <ul className="mt-2 space-y-0.5">
              {conversations.slice(0, 6).map((conv) => (
                <li key={conv.id}>
                  <Link
                    href={`/?conversation=${encodeURIComponent(conv.id)}`}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs text-[#D9E1D5]/75 transition hover:bg-white/5 hover:text-white"
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-white/35" />
                    <span className="truncate">{conv.title ?? 'Genie conversation'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="flex-1" />
        )}

        {/* Editorial leaf card */}
        <div className="relative mt-4 overflow-hidden rounded-xl border border-white/10 bg-[#121D17] p-4">
          <Image
            src="/images/sidebar-leaf.jpg"
            alt=""
            fill
            sizes="200px"
            className="object-cover opacity-55"
          />
          <div className="relative">
            <p className="text-xs font-medium leading-snug text-[#F2EFE7]">
              Good food.
              <br />
              No guesswork.
            </p>
            <span className="mt-2.5 block h-0.5 w-6 bg-[#C96D4D]" />
          </div>
        </div>

        {/* User profile footer */}
        <div className="mt-4 border-t border-white/10 pt-3">
          {user ? (
            <div className="flex items-center justify-between gap-2 px-1">
              <Link href="/preferences" className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#2D4237] text-xs font-medium text-[#F2EFE7]">
                  {getInitials(user.full_name)}
                </span>
                <span className="truncate text-xs font-medium text-[#F2EFE7]">
                  {user.full_name}
                </span>
              </Link>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="rounded-lg p-1.5 text-white/50 transition hover:bg-white/10 hover:text-white"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <Link
              href="/login"
              className="flex items-center justify-center rounded-xl border border-white/15 px-3 py-2 text-xs font-medium text-[#F2EFE7] transition hover:bg-white/10"
            >
              Sign in / Register
            </Link>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile & Tablet compact top bar */}
        <header className="flex items-center justify-between border-b border-[#252722]/8 bg-[#F2EFE7]/95 px-4 py-3 backdrop-blur-sm lg:px-6">
          <div className="flex items-center gap-3 md:hidden">
            <Link href="/">
              <BrandMark light className="h-5 w-5" />
            </Link>
          </div>
          <div className="hidden text-xs text-[#82867C] md:block">
            Food, without the friction.
          </div>
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium ${
                backendStatus === 'waking'
                  ? 'bg-[#F4E5DE] text-[#85402A]'
                  : backendStatus === 'offline'
                    ? 'bg-[#F4E5DE] text-[#85402A]'
                    : 'bg-[#E8E3D7] text-[#252722]'
              }`}
              title={
                backendStatus === 'waking'
                  ? 'Free-tier backend is waking from sleep (typically 30–60s).'
                  : backendStatus === 'offline'
                    ? 'Backend unreachable right now. Refresh to retry safe health check.'
                    : 'Connected to Twiggy API'
              }
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backendStatus === 'online'
                    ? 'bg-[#3D5940]'
                    : backendStatus === 'waking'
                      ? 'animate-pulse bg-[#C96D4D]'
                      : backendStatus === 'offline'
                        ? 'bg-[#B33F2A]'
                        : 'animate-pulse bg-[#82867C]'
                }`}
              />
              {backendStatus === 'waking'
                ? 'Waking up Twiggy...'
                : backendStatus === 'offline'
                  ? 'Offline'
                  : backendStatus === 'checking'
                    ? 'Connecting...'
                    : 'Online'}
            </span>
            {showCartPanel ? (
              <button
                type="button"
                onClick={() => setMobileCartOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#252722]/12 bg-white px-3 py-1 text-xs font-medium text-[#252722] xl:hidden"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span>{cart?.item_count ?? 0}</span>
              </button>
            ) : null}
            {user ? (
              <Link
                href="/preferences"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[#17241D] text-xs font-medium text-[#F2EFE7]"
                title={user.full_name}
              >
                {getInitials(user.full_name)}
              </Link>
            ) : (
              <Link
                href="/login"
                className="rounded-full bg-[#17241D] px-3.5 py-1.5 text-xs font-medium text-[#F2EFE7]"
              >
                Sign in
              </Link>
            )}
          </div>
        </header>

        {backendStatus === 'waking' ? (
          <div
            role="status"
            className="border-b border-[#C96D4D]/25 bg-[#F4E5DE]/80 px-4 py-2 text-center text-xs text-[#7D3A24] lg:px-6"
          >
            <strong>Waking up Twiggy...</strong> Our free-tier server sleeps when idle and usually
            takes 30–60 seconds to wake. Safe health checks are retrying automatically — orders are
            never retried blindly.
          </div>
        ) : backendStatus === 'offline' ? (
          <div
            role="alert"
            className="border-b border-[#C96D4D]/35 bg-[#F4E5DE] px-4 py-2 text-center text-xs text-[#7D3A24] lg:px-6"
          >
            Twiggy API is currently unavailable. Please refresh in a moment to check readiness
            again.
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <main className="min-w-0 flex-1 pb-20 md:pb-0">{children}</main>

          {/* Persistent Desktop Right Cart Panel */}
          {showCartPanel ? (
            <aside className="hidden w-[312px] shrink-0 border-l border-[#252722]/6 p-4 xl:block">
              <div className="sticky top-4 h-[calc(100vh-5.5rem)]">
                <CartPanel />
              </div>
            </aside>
          ) : null}
        </div>
      </div>

      {/* Tablet / Mobile Slide-up Cart Drawer */}
      {mobileCartOpen ? (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-[#17241D]/45 md:items-center md:justify-end xl:hidden"
          onClick={() => setMobileCartOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full flex-col rounded-t-2xl bg-[#F2EFE7] p-3 md:h-full md:max-h-full md:w-[340px] md:rounded-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between px-2">
              <span className="text-xs font-medium text-[#5D6157]">Live Cart</span>
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                className="rounded-full p-1 text-[#5D6157] hover:bg-black/5"
                aria-label="Close cart drawer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <CartPanel compact />
            </div>
          </div>
        </div>
      ) : null}

      {/* Mobile Bottom Navigation */}
      <nav
        className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-[#252722]/10 bg-[#F2EFE7]/95 px-2 py-2 backdrop-blur-sm md:hidden"
        aria-label="Mobile navigation"
      >
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = isNavActive(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex flex-col items-center gap-0.5 rounded-lg px-3 py-1 text-[10px] font-medium ${
                active ? 'text-[#C96D4D]' : 'text-[#5D6157]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      <OrderReceiptModal />
    </div>
  );
}
