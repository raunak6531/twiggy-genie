'use client';

import Link from 'next/link';
import { History, MapPin, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ALLERGENS, DIETS, SUPPORTED_CITIES, type Diet, type SupportedCity } from '@twiggy/shared';
import { AppShell } from '@/components/AppShell';
import { api, ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useCart } from '@/lib/cart-context';
import type { PreferenceMemorySummary, UserAddress } from '@/lib/types';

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

  const [memory, setMemory] = useState<PreferenceMemorySummary | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [confirmClearMemory, setConfirmClearMemory] = useState(false);
  const [memoryMsg, setMemoryMsg] = useState<string | null>(null);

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

    setMemoryLoading(true);
    void api
      .getPreferenceMemory()
      .then((res) => setMemory(res.memory))
      .catch(() => undefined)
      .finally(() => setMemoryLoading(false));
  }, [user]);

  const handleToggleMemory = async () => {
    if (!user) return;
    const nextEnabled = !(memory?.enabled ?? user.preference_memory_enabled ?? true);
    setMemoryBusy(true);
    setMemoryMsg(null);
    setErr(null);
    try {
      const updated = await api.updateProfile({ preference_memory_enabled: nextEnabled });
      setUser(updated.user);
      const memRes = await api.getPreferenceMemory();
      setMemory(memRes.memory);
      setMemoryMsg(
        nextEnabled
          ? 'Preference memory enabled for Genie suggestions.'
          : 'Preference memory paused. Genie will no longer use your past orders.',
      );
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : 'Unable to update preference memory.');
    } finally {
      setMemoryBusy(false);
    }
  };

  const handleClearMemory = async () => {
    setMemoryBusy(true);
    setMemoryMsg(null);
    setErr(null);
    try {
      const res = await api.clearPreferenceMemory();
      setMemory(res.memory);
      setConfirmClearMemory(false);
      setMemoryMsg('Derived memory cleared. Your past orders and receipts are untouched.');
    } catch (error) {
      setErr(error instanceof ApiClientError ? error.message : 'Unable to clear preference memory.');
    } finally {
      setMemoryBusy(false);
    }
  };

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

            {/* Preference Memory Controls & Preview */}
            <section className="rounded-2xl border border-[#252722]/10 bg-white p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <History className="h-4 w-4 text-[#C96D4D]" />
                    <h2 className="font-editorial text-2xl text-[#252722]">Preference memory</h2>
                  </div>
                  <p className="mt-1 max-w-[54ch] text-xs leading-relaxed text-[#565A50]">
                    Lets Genie personalize suggestions from your non-cancelled orders when you ask
                    for &ldquo;my usual&rdquo; or similar dishes. Current diet, allergens, and budgets
                    always take priority.
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={memory?.enabled ?? user.preference_memory_enabled ?? true}
                  aria-label="Use past orders for Genie suggestions"
                  disabled={memoryBusy}
                  onClick={() => void handleToggleMemory()}
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition disabled:opacity-60 ${
                    (memory?.enabled ?? user.preference_memory_enabled ?? true)
                      ? 'border-[#17241D] bg-[#17241D]'
                      : 'border-[#252722]/20 bg-[#E7E1D4]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      (memory?.enabled ?? user.preference_memory_enabled ?? true)
                        ? 'translate-x-6'
                        : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              {memoryLoading ? (
                <div className="mt-4 h-16 animate-pulse rounded-xl bg-[#F7F5F0]" />
              ) : memory ? (
                <div className="mt-4 rounded-xl border border-[#252722]/8 bg-[#F7F5F0] p-4">
                  {!memory.enabled ? (
                    <p className="text-xs text-[#565A50]">
                      Memory is paused. Genie will not read your order history during chats.
                    </p>
                  ) : !memory.has_history ? (
                    <p className="text-xs text-[#565A50]">
                      No eligible order history is currently remembered. Place a completed order to
                      unlock personalized suggestions.
                    </p>
                  ) : (
                    <div className="space-y-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2 text-[#565A50]">
                        <span className="rounded-full bg-[#E9EFE6] px-2.5 py-0.5 font-medium capitalize text-[#2E4631]">
                          {memory.confidence} confidence
                        </span>
                        <span className="tabular-nums">
                          {memory.completed_orders_count} delivered
                          {memory.in_flight_orders_count > 0
                            ? ` · ${memory.in_flight_orders_count} in progress`
                            : ''}
                        </span>
                      </div>

                      {memory.top_dishes.length > 0 ? (
                        <div>
                          <p className="text-[10.5px] font-medium uppercase tracking-[0.1em] text-[#787D72]">
                            Remembered dishes
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {memory.top_dishes.slice(0, 3).map((d) => (
                              <span
                                key={d.dish_id}
                                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] ${
                                  d.eligible
                                    ? 'border-[#252722]/10 bg-white text-[#252722]'
                                    : 'border-[#C96D4D]/30 bg-[#F4E6DF] text-[#85402A]'
                                }`}
                              >
                                <span>{d.name}</span>
                                <span className="text-[#787D72]">×{d.order_count}</span>
                                {!d.eligible && d.ineligible_reason ? (
                                  <span className="text-[10px] font-medium">
                                    · {d.ineligible_reason.toLowerCase().replaceAll('_', ' ')}
                                  </span>
                                ) : null}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {memory.top_restaurants.length > 0 ? (
                        <p className="text-[#565A50]">
                          Top kitchens:{' '}
                          <span className="font-medium text-[#252722]">
                            {memory.top_restaurants
                              .slice(0, 2)
                              .map((r) => r.name)
                              .join(', ')}
                          </span>
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : null}

              {memoryMsg ? (
                <p className="mt-3 rounded-xl bg-[#D9E1D5] px-3.5 py-2 text-xs font-medium text-[#2E4631]">
                  {memoryMsg}
                </p>
              ) : null}

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#252722]/8 pt-4">
                <p className="text-[11px] text-[#787D72]">
                  Clearing or pausing memory never deletes your past orders or receipts.
                </p>
                {!confirmClearMemory ? (
                  <button
                    type="button"
                    disabled={memoryBusy}
                    onClick={() => setConfirmClearMemory(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#252722]/14 bg-[#F7F5F0] px-3.5 py-2 text-xs font-medium text-[#252722] transition hover:border-[#C96D4D]/45 hover:text-[#85402A] disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Clear derived memory
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={memoryBusy}
                      onClick={() => setConfirmClearMemory(false)}
                      className="rounded-xl border border-[#252722]/12 bg-white px-3 py-1.5 text-xs text-[#565A50]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={memoryBusy}
                      onClick={() => void handleClearMemory()}
                      className="rounded-xl bg-[#85402A] px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-[#6e3422] disabled:opacity-60"
                    >
                      {memoryBusy ? 'Clearing...' : 'Confirm clear'}
                    </button>
                  </div>
                )}
              </div>
            </section>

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
