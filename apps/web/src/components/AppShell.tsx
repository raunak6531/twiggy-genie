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
  const [showSidebarMedia, setShowSidebarMedia] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => setShowSidebarMedia(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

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
      <aside className="hidden w-[244px] shrink-0 flex-col border-r border-black/10 bg-[#17241D] px-4 py-6 text-[#F2EFE7] md:flex">
        <Link href="/" className="px-2 focus-visible:outline-[#C96D4D]">
          <BrandMark className="h-6 w-6" />
        </Link>

        <button
          type="button"
          onClick={handleNewChat}
          className="mt-7 flex items-center justify-between rounded-xl border border-white/12 bg-[#203128] px-3.5 py-2.5 text-[13px] font-medium text-[#F2EFE7] transition duration-150 hover:border-white/22 hover:bg-[#273B30]"
        >
          <span className="inline-flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#D9E1D5]" />
            New Chat
          </span>
          <span className="rounded border border-white/10 bg-black/15 px-1.5 py-0.5 text-[10px] font-normal text-white/55">
            ⌘K
          </span>
        </button>

        <p className="mt-6 px-3 text-[10px] font-medium uppercase tracking-[0.16em] text-white/38">
          Menu
        </p>
        <nav className="mt-2 space-y-1" aria-label="Primary navigation">
          {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
            const active = isNavActive(href);
            return (
              <Link
                key={href}
                href={href}
                className={`relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] transition duration-150 ${
                  active
                    ? 'bg-[#203128] font-medium text-[#F2EFE7] shadow-[inset_0_0_0_1px_rgba(201,109,77,0.35)]'
                    : 'text-[#D9E1D5]/78 hover:bg-white/5 hover:text-[#F2EFE7]'
                }`}
              >
                {active ? (
                  <span
                    className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[#C96D4D]"
                    aria-hidden="true"
                  />
                ) : null}
                <Icon className={`h-4 w-4 ${active ? 'text-[#C96D4D]' : 'text-[#D9E1D5]/60'}`} />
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
          {showSidebarMedia ? (
            <Image
              src="/images/sidebar-leaf.jpg"
              alt=""
              fill
              sizes="200px"
              className="object-cover opacity-55"
            />
          ) : null}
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
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[#252722]/8 bg-[#F2EFE7]/95 px-4 py-3 backdrop-blur-sm lg:px-7">
          <div className="flex items-center gap-3 md:hidden">
            <Link href="/" className="inline-flex min-h-[36px] items-center">
              <BrandMark light className="h-5 w-5" />
            </Link>
          </div>
          <div className="hidden items-center gap-2.5 text-xs text-[#565A50] md:flex">
            <span className="font-medium text-[#252722]">Food, without the friction.</span>
            <span className="text-[#252722]/20">·</span>
            <span className="text-[#787D72]">Indian kitchen concierge</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium sm:px-3 ${
                backendStatus === 'waking'
                  ? 'border-[#C96D4D]/30 bg-[#F4E6DF] text-[#85402A]'
                  : backendStatus === 'offline'
                    ? 'border-[#B33F2A]/30 bg-[#F4E6DF] text-[#7D2B1D]'
                    : backendStatus === 'online'
                      ? 'border-[#3D5940]/20 bg-[#E9EFE6] text-[#2E4631]'
                      : 'border-[#252722]/10 bg-[#E7E1D4]/80 text-[#565A50]'
              }`}
              title={
                backendStatus === 'waking'
                  ? 'Free-tier backend is waking from sleep (typically 30–60s).'
                  : backendStatus === 'offline'
                    ? 'Backend unreachable right now. Refresh to retry safe health check.'
                    : backendStatus === 'checking'
                      ? 'Checking backend readiness...'
                      : 'Connected to Twiggy API'
              }
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backendStatus === 'online'
                    ? 'bg-[#2E4631]'
                    : backendStatus === 'waking'
                      ? 'animate-pulse bg-[#C96D4D]'
                      : backendStatus === 'offline'
                        ? 'bg-[#B33F2A]'
                        : 'animate-pulse bg-[#787D72]'
                }`}
              />
              <span>
                {backendStatus === 'waking'
                  ? 'Waking up Twiggy...'
                  : backendStatus === 'offline'
                    ? 'Unavailable'
                    : backendStatus === 'checking'
                      ? 'Connecting...'
                      : 'Online'}
              </span>
            </span>
            {showCartPanel ? (
              <button
                type="button"
                onClick={() => setMobileCartOpen(true)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#252722]/12 bg-white px-3 py-1 text-xs font-medium text-[#252722] transition hover:border-[#252722]/25 xl:hidden"
                aria-label="Open cart"
              >
                <ShoppingBag className="h-3.5 w-3.5" />
                <span className="tabular-nums">{cart?.item_count ?? 0}</span>
              </button>
            ) : null}
            {user ? (
              <Link
                href="/preferences"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[#17241D] text-xs font-medium text-[#F2EFE7] transition hover:bg-[#203128]"
                title={user.full_name}
              >
                {getInitials(user.full_name)}
              </Link>
            ) : (
              <Link
                href="/login"
                className="inline-flex min-h-[36px] items-center rounded-full bg-[#17241D] px-3.5 py-1.5 text-xs font-medium text-[#F2EFE7] transition hover:bg-[#203128]"
              >
                Sign in
              </Link>
            )}
          </div>
        </header>

        {backendStatus === 'waking' ? (
          <div
            role="status"
            className="border-b border-[#C96D4D]/25 bg-[#F4E6DF] px-4 py-2 text-center text-xs text-[#7D3A24] lg:px-7"
          >
            <strong>Waking up Twiggy...</strong> Our free-tier server sleeps when idle and usually
            takes 30–60 seconds to wake. Safe health checks are retrying automatically — orders are
            never retried blindly.
          </div>
        ) : backendStatus === 'offline' ? (
          <div
            role="alert"
            className="border-b border-[#B33F2A]/25 bg-[#F4E6DF] px-4 py-2 text-center text-xs text-[#7D2B1D] lg:px-7"
          >
            Twiggy API is currently unavailable after waiting for startup. Please refresh to run a
            safe health check again.
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <main className="min-w-0 flex-1 pb-20 md:pb-0">{children}</main>

          {/* Persistent Desktop Right Cart Panel */}
          {showCartPanel ? (
            <aside className="hidden w-[328px] shrink-0 border-l border-[#252722]/7 bg-[#F7F5F0]/55 p-4 xl:block">
              <div className="sticky top-[4.5rem] h-[calc(100vh-5.75rem)]">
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
        className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-around border-t border-[#252722]/10 bg-[#F7F5F0]/95 px-2 py-1.5 backdrop-blur-sm md:hidden"
        aria-label="Mobile navigation"
      >
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = isNavActive(href);
          return (
            <Link
              key={href}
              href={href}
              className={`flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-0.5 rounded-xl px-2.5 py-1 text-[10.5px] font-medium transition ${
                active ? 'bg-[#F4E6DF]/75 text-[#A65134]' : 'text-[#565A50]'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" />
              <span>{label}</span>
            </Link>
          );
        })}
      </nav>

      <OrderReceiptModal />
    </div>
  );
}
