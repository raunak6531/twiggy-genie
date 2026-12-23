'use client';

import Link from 'next/link';
import { MapPin, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ALLERGENS, DIETS, SUPPORTED_CITIES, type Diet, type SupportedCity } from '@twiggy/shared';
import { AppShell } from '@/components/AppShell';
import { api, ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useCart } from '@/lib/cart-context';
import type { UserAddress } from '@/lib/types';

export default function PreferencesPage() {
  const { user, loading: authLoading, setUser } = useAuth();
  const { refreshCart } = useCart();

  const [fullName, setFullName] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [city, setCity] = useState<string>('Bengaluru');
  const [budget, setBudget] = useState('');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const [addresses, setAddresses] = useState<UserAddress[]>([]);
  const [newLabel, setNewLabel] = useState('Work');
  const [newLine1, setNewLine1] = useState('');
  const [newCity, setNewCity] = useState<SupportedCity>('Bengaluru');

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name);
    setDiet(user.diet);
    setCity(user.city);
    setBudget(user.budget_limit ? String(user.budget_limit) : '');
    setAllergens(user.allergens);
    setNewCity((SUPPORTED_CITIES.includes(user.city as SupportedCity) ? user.city : 'Bengaluru') as SupportedCity);

    void api
      .listAddresses()
      .then((res) => setAddresses(res.addresses))
      .catch(() => undefined);
  }, [user]);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    setErr(null);
    try {
      const budgetNum = budget.trim() ? Number(budget) : null;
      const res = await api.updateProfile({
        full_name: fullName,
        diet,
        allergens,
        city,
        budget_limit: budgetNum && budgetNum > 0 ? budgetNum : null,
      });
      setUser(res.user);
      await refreshCart();
      setMsg('Preferences saved. Guardrails updated immediately.');
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : 'Unable to save preferences.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddAddress = async (e: FormEvent) => {
    e.preventDefault();
    if (!newLine1.trim()) return;
    setErr(null);
    try {
      const res = await api.createAddress({
        label: newLabel.trim() || 'Home',
        line1: newLine1.trim(),
        city: newCity,
      });
      setAddresses((prev) => [...prev, res.address]);
      setNewLine1('');
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : 'Unable to add address.');
    }
  };

  const handleDeleteAddress = async (id: string) => {
    setErr(null);
    try {
      await api.deleteAddress(id);
      setAddresses((prev) => prev.filter((a) => a.id !== id));
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : 'Could not delete address.');
    }
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-3xl px-5 py-8 sm:px-8">
        <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-[#82867C]">
          Profile &amp; Guardrails
        </p>
        <h1 className="font-editorial mt-1 text-4xl text-[#252722] sm:text-5xl">Preferences</h1>

        {!user && !authLoading ? (
          <div className="mt-8 rounded-2xl border border-[#252722]/10 bg-white px-6 py-12 text-center">
            <p className="text-sm font-medium text-[#252722]">Sign in to manage preferences</p>
            <Link
              href="/login"
              className="mt-4 inline-block rounded-xl bg-[#17241D] px-5 py-2.5 text-xs font-medium text-[#F2EFE7]"
            >
              Sign in
            </Link>
          </div>
        ) : user ? (
          <div className="mt-6 space-y-6">
            <form
              onSubmit={(e) => void saveProfile(e)}
              className="rounded-2xl border border-[#252722]/10 bg-white p-6"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="pref-name" className="block text-xs font-medium text-[#252722]">
                    Full name
                  </label>
                  <input
                    id="pref-name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3.5 py-2 text-sm focus:border-[#17241D] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="pref-city" className="block text-xs font-medium text-[#252722]">
                    City
                  </label>
                  <select
                    id="pref-city"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3.5 py-2 text-sm focus:border-[#17241D] focus:outline-none"
                  >
                    {SUPPORTED_CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pref-diet" className="block text-xs font-medium text-[#252722]">
                    Canonical Diet
                  </label>
                  <select
                    id="pref-diet"
                    value={diet}
                    onChange={(e) => setDiet(e.target.value as Diet)}
                    className="mt-1.5 w-full rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3.5 py-2 text-sm capitalize focus:border-[#17241D] focus:outline-none"
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pref-budget" className="block text-xs font-medium text-[#252722]">
                    Default budget preference (₹)
                  </label>
                  <input
                    id="pref-budget"
                    type="number"
                    min={1}
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    placeholder="Optional"
                    className="mt-1.5 w-full rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3.5 py-2 text-sm tabular-nums focus:border-[#17241D] focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-5">
                <span className="block text-xs font-medium text-[#252722]">
                  Mandatory allergen exclusions
                </span>
                <div className="mt-2 flex flex-wrap gap-2">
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
                            : 'border-[#252722]/12 bg-[#FAF8F3] text-[#5D6157] hover:border-[#252722]/30'
                        }`}
                      >
                        {a.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>

              {msg ? (
                <p className="mt-4 rounded-xl bg-[#D9E1D5] px-3.5 py-2 text-xs font-medium text-[#2E4631]">
                  {msg}
                </p>
              ) : null}
              {err ? (
                <p className="mt-4 rounded-xl bg-[#F4E5DE] px-3.5 py-2 text-xs text-[#85402A]">
                  {err}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={saving}
                className="mt-5 rounded-xl bg-[#17241D] px-5 py-2.5 text-sm font-medium text-[#F2EFE7] transition hover:bg-[#203128] disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save preferences'}
              </button>
            </form>

            {/* Saved Addresses */}
            <section className="rounded-2xl border border-[#252722]/10 bg-white p-6">
              <h2 className="font-editorial text-2xl text-[#252722]">Delivery addresses</h2>

              <ul className="mt-4 divide-y divide-[#252722]/8">
                {addresses.map((addr) => (
                  <li key={addr.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="flex items-start gap-2.5">
                      <MapPin className="mt-0.5 h-4 w-4 text-[#C96D4D]" />
                      <div>
                        <p className="text-sm font-medium text-[#252722]">
                          {addr.label}{' '}
                          {addr.is_default ? (
                            <span className="ml-1 rounded-full bg-[#D9E1D5] px-2 py-0.5 text-[10px] font-medium text-[#2E4631]">
                              Default
                            </span>
                          ) : null}
                        </p>
                        <p className="text-xs text-[#82867C]">
                          {addr.line1}, {addr.city}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAddress(addr.id)}
                      className="rounded-lg p-1.5 text-[#82867C] transition hover:bg-[#F4E5DE] hover:text-[#C96D4D]"
                      aria-label={`Delete ${addr.label}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>

              <form
                onSubmit={(e) => void handleAddAddress(e)}
                className="mt-4 grid gap-2 border-t border-[#252722]/8 pt-4 sm:grid-cols-[120px_1fr_140px_auto]"
              >
                <input
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Label"
                  className="rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3 py-2 text-xs focus:outline-none"
                />
                <input
                  value={newLine1}
                  onChange={(e) => setNewLine1(e.target.value)}
                  placeholder="Street address"
                  required
                  className="rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3 py-2 text-xs focus:outline-none"
                />
                <select
                  value={newCity}
                  onChange={(e) => setNewCity(e.target.value as SupportedCity)}
                  className="rounded-xl border border-[#252722]/15 bg-[#FAF8F3] px-3 py-2 text-xs focus:outline-none"
                >
                  {SUPPORTED_CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#17241D] px-3.5 py-2 text-xs font-medium text-[#F2EFE7]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </form>
            </section>
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
