'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { BrandMark } from '@/components/BrandMark';
import { ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';

export default function LoginPage() {
  const router = useRouter();
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await login(email, password);
      router.push('/');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid min-h-screen bg-[#F2EFE7] lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-[#17241D] p-12 text-[#F2EFE7] lg:flex">
        <Image
          src="/images/sidebar-leaf.jpg"
          alt=""
          fill
          sizes="50vw"
          className="object-cover opacity-50"
        />
        <div className="relative">
          <Link href="/">
            <BrandMark className="h-7 w-7" />
          </Link>
        </div>
        <div className="relative max-w-md">
          <h1 className="font-editorial text-5xl leading-[1.06]">
            Food, without the <span className="italic text-[#C96D4D]">friction</span>.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-[#D9E1D5]/80">
            Every recommendation respects your diet, allergens, budget, and delivery window —
            verified server-side before an order is ever placed.
          </p>
        </div>
        <p className="relative text-xs text-white/45">Twiggy Genie · Powered by MCP &amp; Gemini</p>
      </div>

      <div className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <Link href="/">
              <BrandMark light className="h-6 w-6" />
            </Link>
          </div>
          <h2 className="font-editorial text-4xl text-[#252722]">Welcome back</h2>
          <p className="mt-1.5 text-sm text-[#5D6157]">
            Sign in to continue ordering with Genie.
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-7 space-y-4">
            <div>
              <label htmlFor="login-email" className="block text-xs font-medium text-[#252722]">
                Email
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 w-full rounded-xl border border-[#252722]/15 bg-white px-3.5 py-2.5 text-sm text-[#252722] focus:border-[#17241D] focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-medium text-[#252722]">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="mt-1.5 w-full rounded-xl border border-[#252722]/15 bg-white px-3.5 py-2.5 text-sm text-[#252722] focus:border-[#17241D] focus:outline-none"
              />
            </div>

            {error ? (
              <p className="rounded-lg bg-[#F4E5DE] px-3 py-2 text-xs text-[#85402A]">{error}</p>
            ) : null}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-[#17241D] px-4 py-3 text-sm font-medium text-[#F2EFE7] transition hover:bg-[#203128] disabled:opacity-60"
            >
              {submitting ? 'Signing in...' : 'Sign in'}
            </button>
          </form>

          <p className="mt-6 text-center text-xs text-[#5D6157]">
            New to Twiggy?{' '}
            <Link href="/register" className="font-medium text-[#C96D4D] hover:underline">
              Create an account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
