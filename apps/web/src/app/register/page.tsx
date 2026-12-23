'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ALLERGENS, DIETS, SUPPORTED_CITIES, type Diet } from '@twiggy/shared';
import { BrandMark } from '@/components/BrandMark';
import { formatApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';

export default function RegisterPage() {
  const router = useRouter();
  const { register } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [city, setCity] = useState<string>('Bengaluru');
  const [budget, setBudget] = useState('500');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [line1, setLine1] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedBudget = budget.trim();
    let budgetLimit: number | null = null;
    if (trimmedBudget) {
      const parsed = Number(trimmedBudget);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        setError('Default budget must be a positive whole rupee amount.');
        return;
      }
      budgetLimit = parsed;
    }

    const trimmedLine1 = line1.trim();
    if (trimmedLine1.length === 1) {
      setError('Delivery street must be at least 2 characters, or leave it blank.');
      return;
    }

    setSubmitting(true);
    try {
      await register({
        email: email.trim(),
        password,
        full_name: fullName.trim(),
        diet,
        allergens,
        city,
        budget_limit: budgetLimit,
        ...(trimmedLine1
          ? {
              address: {
                label: 'Home',
                line1: trimmedLine1,
                city: city as (typeof SUPPORTED_CITIES)[number],
              },
            }
          : {}),
      });
      router.push('/');
    } catch (err) {
      setError(formatApiError(err, 'Unable to create account.'));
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
            Dining built around <span className="italic text-[#C96D4D]">your rules</span>.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-[#D9E1D5]/80">
            Save your dietary profile and allergens once. Twiggy enforces them on every restaurant
            search, cart mutation, and order preview.
          </p>
        </div>
        <p className="relative text-xs text-white/45">Twiggy Genie · Powered by MCP &amp; Gemini</p>
      </div>

      <div className="flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-md">
          <div className="mb-6 lg:hidden">
            <Link href="/">
              <BrandMark light className="h-6 w-6" />
            </Link>
          </div>
          <h2 className="font-editorial text-4xl text-[#252722]">Create account</h2>
          <p className="mt-1 text-sm text-[#5D6157]">
            Personalize your dietary guardrails and delivery city.
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-name" className="block text-xs font-medium text-[#252722]">
                  Full name
                </label>
                <input
                  id="reg-name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm focus:border-[#17241D] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="reg-city" className="block text-xs font-medium text-[#252722]">
                  City
                </label>
                <select
                  id="reg-city"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm focus:border-[#17241D] focus:outline-none"
                >
                  {SUPPORTED_CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-email" className="block text-xs font-medium text-[#252722]">
                  Email
                </label>
                <input
                  id="reg-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm focus:border-[#17241D] focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="reg-password" className="block text-xs font-medium text-[#252722]">
                  Password (8+ chars)
                </label>
                <input
                  id="reg-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm focus:border-[#17241D] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-diet" className="block text-xs font-medium text-[#252722]">
                  Diet
                </label>
                <select
                  id="reg-diet"
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as Diet)}
                  className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm capitalize focus:border-[#17241D] focus:outline-none"
                >
                  {DIETS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="reg-budget" className="block text-xs font-medium text-[#252722]">
                  Default budget (₹)
                </label>
                <input
                  id="reg-budget"
                  type="number"
                  min={1}
                  step={1}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm tabular-nums focus:border-[#17241D] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-[#252722]">Allergens to avoid</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {ALLERGENS.map((a) => {
                  const selected = allergens.includes(a);
                  return (
                    <button
                      key={a}
                      type="button"
                      onClick={() => toggleAllergen(a)}
                      className={`rounded-full border px-3 py-1 text-xs capitalize transition ${
                        selected
                          ? 'border-[#C96D4D] bg-[#F4E5DE] font-medium text-[#85402A]'
                          : 'border-[#252722]/12 bg-white text-[#5D6157] hover:border-[#252722]/30'
                      }`}
                    >
                      {a.replace('_', ' ')}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="reg-line1" className="block text-xs font-medium text-[#252722]">
                Default delivery street (optional)
              </label>
              <input
                id="reg-line1"
                value={line1}
                onChange={(e) => setLine1(e.target.value)}
                placeholder="e.g. Indiranagar 100 Feet Road"
                className="mt-1 w-full rounded-xl border border-[#252722]/15 bg-white px-3 py-2 text-sm focus:border-[#17241D] focus:outline-none"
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
              {submitting ? 'Creating account...' : 'Create account'}
            </button>
          </form>

          <p className="mt-5 text-center text-xs text-[#5D6157]">
            Already have an account?{' '}
            <Link href="/login" className="font-medium text-[#C96D4D] hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
