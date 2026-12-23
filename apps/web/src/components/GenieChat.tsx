'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowUpRight,
  Clock,
  Leaf,
  Paperclip,
  ShieldAlert,
  ShieldOff,
  Wallet,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { api, ApiClientError, streamChatMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useCart } from '@/lib/cart-context';
import type { CartSummary, OrderDetail, OrderPreview } from '@/lib/types';
import { AppShell } from './AppShell';
import { formatInr, getInitials } from './BrandMark';
import { ToolActivityCard, type ToolTraceItem } from './ToolActivityCard';

function renderRichInline(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`b-${key++}`} className="font-semibold text-[#17241D]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`c-${key++}`}
          className="rounded bg-[#F2EFE7] px-1 py-0.5 text-[12px] text-[#252722]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools: ToolTraceItem[];
  preview?: OrderPreview;
  confirmationPrompt?: {
    stage: 'AWAITING_HIGH_VALUE_CONFIRM' | 'AWAITING_ORDER_CONFIRM';
    total: number | null;
    reason?: string;
  };
  placedOrder?: OrderDetail;
  clarification?: string;
  error?: string;
  streaming?: boolean;
}

const SUGGESTION_PROMPTS = [
  'Find me something spicy under ₹300, vegetarian, no peanuts, within 30 minutes.',
  'Show top-rated South Indian restaurants open now.',
  'Get me a light Jain lunch without gluten.',
  'Track my most recent order.',
];

export function GenieChat() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading: authLoading, refreshConversations } = useAuth();
  const { cart, setCartDirect, refreshCart } = useCart();

  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [loadingConv, setLoadingConv] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const startNewChat = useCallback(() => {
    abortRef.current?.abort();
    setConversationId(undefined);
    setMessages([]);
    setComposerError(null);
    setIsStreaming(false);
    router.replace('/');
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [router]);

  // Support Cmd/Ctrl+K shortcut for New Chat.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        startNewChat();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startNewChat]);

  // Load conversation if specified in query string (?conversation=<id> or ?new=1).
  useEffect(() => {
    const isNew = searchParams.get('new');
    const convParam = searchParams.get('conversation');

    if (isNew === '1') {
      startNewChat();
      return;
    }
    if (!convParam || !user || convParam === conversationId) return;

    setLoadingConv(true);
    void (async () => {
      try {
        const data = await api.getConversation(convParam);
        setConversationId(data.conversation.id);
        const rebuilt: ChatMessage[] = [];
        let activeTools: ToolTraceItem[] = [];

        for (const msg of data.messages) {
          if (msg.role === 'user' && msg.content) {
            activeTools = [];
            rebuilt.push({
              id: msg.id,
              role: 'user',
              text: msg.content,
              tools: [],
            });
          } else if (msg.role === 'function_call' && msg.tool_name) {
            activeTools.push({
              id: msg.tool_call_id ?? msg.id,
              toolName: msg.tool_name,
              status: 'running',
            });
          } else if (msg.role === 'function_result' && msg.tool_name) {
            const isErr = Boolean(msg.payload?.is_error);
            const target = activeTools.find((t) => t.id === msg.tool_call_id);
            if (target) {
              target.status = isErr ? 'error' : 'completed';
            }
          } else if (msg.role === 'model' && msg.content) {
            rebuilt.push({
              id: msg.id,
              role: 'assistant',
              text: msg.content,
              tools: activeTools,
            });
            activeTools = [];
          }
        }
        setMessages(rebuilt);
      } catch {
        setComposerError('Could not load that conversation.');
      } finally {
        setLoadingConv(false);
      }
    })();
  }, [searchParams, user, conversationId, startNewChat]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, isStreaming]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || isStreaming) return;
      if (!user) {
        router.push('/login');
        return;
      }

      setDraft('');
      setComposerError(null);
      setIsStreaming(true);

      const userMsgId = `u-${Date.now()}`;
      const assistantMsgId = `a-${Date.now()}`;

      setMessages((prev) => [
        ...prev,
        { id: userMsgId, role: 'user', text, tools: [] },
        { id: assistantMsgId, role: 'assistant', text: '', tools: [], streaming: true },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        await streamChatMessage({
          message: text,
          conversationId,
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === 'message_start') {
              const cid = event.data.conversation_id;
              if (typeof cid === 'string') setConversationId(cid);
              return;
            }

            if (event.type === 'text_delta') {
              const chunk = typeof event.data.text === 'string' ? event.data.text : '';
              if (!chunk) return;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId ? { ...m, text: m.text + chunk } : m,
                ),
              );
              return;
            }

            if (event.type === 'tool_call_start') {
              const callId =
                typeof event.data.call_id === 'string'
                  ? event.data.call_id
                  : `tc-${Date.now()}-${Math.random()}`;
              const toolName =
                typeof event.data.tool_name === 'string' ? event.data.tool_name : 'tool';
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        tools: [...m.tools, { id: callId, toolName, status: 'running' }],
                      }
                    : m,
                ),
              );
              return;
            }

            if (event.type === 'tool_call_result') {
              const callId = typeof event.data.call_id === 'string' ? event.data.call_id : '';
              const status = event.data.status === 'error' ? 'error' : 'completed';
              const latencyMs =
                typeof event.data.latency_ms === 'number' ? event.data.latency_ms : undefined;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? {
                        ...m,
                        tools: m.tools.map((t) =>
                          t.id === callId ? { ...t, status, latencyMs } : t,
                        ),
                      }
                    : m,
                ),
              );
              return;
            }

            if (event.type === 'cart_update') {
              if (event.data.cart) {
                setCartDirect(event.data.cart as CartSummary);
              }
              return;
            }

            if (event.type === 'order_preview') {
              const preview = event.data.preview as OrderPreview | undefined;
              if (preview) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === assistantMsgId ? { ...m, preview } : m)),
                );
              }
              return;
            }

            if (event.type === 'confirmation_required') {
              const stage =
                event.data.stage === 'AWAITING_HIGH_VALUE_CONFIRM'
                  ? 'AWAITING_HIGH_VALUE_CONFIRM'
                  : 'AWAITING_ORDER_CONFIRM';
              const total = typeof event.data.total === 'number' ? event.data.total : null;
              const reason =
                typeof event.data.reason === 'string' ? event.data.reason : undefined;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, confirmationPrompt: { stage, total, reason } }
                    : m,
                ),
              );
              return;
            }

            if (event.type === 'clarification_required') {
              const question =
                typeof event.data.question === 'string' ? event.data.question : undefined;
              if (question) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId ? { ...m, clarification: question } : m,
                  ),
                );
              }
              return;
            }

            if (event.type === 'order_placed') {
              const order = event.data.order as OrderDetail | undefined;
              if (order) {
                setMessages((prev) =>
                  prev.map((m) => (m.id === assistantMsgId ? { ...m, placedOrder: order } : m)),
                );
                void refreshCart();
              }
              return;
            }

            if (event.type === 'error') {
              const message =
                typeof event.data.message === 'string'
                  ? event.data.message
                  : 'Something went wrong.';
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId ? { ...m, error: message, streaming: false } : m,
                ),
              );
              return;
            }

            if (event.type === 'done') {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantMsgId ? { ...m, streaming: false } : m)),
              );
            }
          },
        });
        await refreshConversations();
      } catch (err) {
        if ((err as { name?: string }).name === 'AbortError') return;
        const msg =
          err instanceof ApiClientError ? err.message : 'Unable to reach Genie right now.';
        setComposerError(msg);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, streaming: false, error: msg } : m,
          ),
        );
      } finally {
        setIsStreaming(false);
        abortRef.current = null;
      }
    },
    [conversationId, isStreaming, refreshCart, refreshConversations, router, setCartDirect, user],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(draft);
  };

  const firstName = user?.full_name.trim().split(/\s+/)[0] ?? 'there';
  const effectiveDiet = cart?.effective_constraints.effective_diet ?? user?.diet;
  const effectiveAllergens = cart?.effective_constraints.effective_allergens ?? user?.allergens ?? [];
  const activeMaxTotal =
    cart?.effective_constraints.cart_max_total ?? user?.budget_limit ?? null;
  const activeEta = cart?.effective_constraints.effective_max_eta_minutes ?? null;

  return (
    <AppShell onNewChat={startNewChat}>
      <div className="relative flex min-h-[calc(100vh-3.5rem)] flex-col overflow-hidden">
        {/* Subtle editorial overhead food photography on warm porcelain canvas */}
        <div className="pointer-events-none absolute right-0 top-0 h-[250px] w-full max-w-[680px] opacity-30 sm:h-[310px] sm:opacity-95">
          <Image
            src="/images/hero-editorial.jpg"
            alt=""
            fill
            priority
            sizes="(max-width: 1024px) 100vw, 680px"
            className="object-cover object-right-top"
          />
          <div className="absolute inset-0 bg-[#F2EFE7]/45 sm:bg-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#F2EFE7] via-[#F2EFE7]/75 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#F2EFE7] via-[#F2EFE7]/20 to-transparent" />
        </div>

        {/* Scrollable Conversation Area */}
        <div className="relative z-10 mx-auto flex w-full max-w-[760px] flex-1 flex-col px-5 pt-10 pb-24 sm:px-8 md:pb-6">
          <div className={messages.length === 0 ? 'my-auto py-8' : 'mb-8'}>
            <h1 className="font-editorial text-[42px] leading-[1.06] tracking-[-0.015em] text-[#252722] sm:text-[54px]">
              Hi {firstName},
              <br />
              What sounds{' '}
              <span className="italic text-[#C96D4D]">good</span> today?
            </h1>
            <p className="mt-3 text-sm text-[#5D6157]">
              Your AI food assistant, powered by Twiggy MCP &amp; Gemini.
            </p>

            {!user && !authLoading ? (
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Link
                  href="/login"
                  className="rounded-xl bg-[#17241D] px-5 py-2.5 text-sm font-medium text-[#F2EFE7] transition hover:bg-[#203128]"
                >
                  Sign in to order
                </Link>
                <Link
                  href="/register"
                  className="rounded-xl border border-[#252722]/15 bg-white/80 px-5 py-2.5 text-sm font-medium text-[#252722] transition hover:bg-white"
                >
                  Create account
                </Link>
                <Link
                  href="/discover"
                  className="px-2 py-2 text-sm font-medium text-[#C96D4D] underline-offset-4 hover:underline"
                >
                  Explore menus →
                </Link>
              </div>
            ) : null}

            {messages.length === 0 && user ? (
              <div className="mt-7 grid gap-2 sm:grid-cols-2">
                {SUGGESTION_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(prompt)}
                    className="rounded-xl border border-[#252722]/10 bg-white/80 px-4 py-3 text-left text-xs leading-relaxed text-[#252722] backdrop-blur-sm transition duration-150 hover:border-[#C96D4D]/45 hover:bg-white"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {loadingConv ? (
            <div className="space-y-3 py-6">
              <div className="ml-auto h-12 w-2/3 animate-pulse rounded-2xl bg-[#E8E3D7]" />
              <div className="h-20 w-3/4 animate-pulse rounded-2xl bg-white/80" />
            </div>
          ) : (
            <div className="space-y-5">
              {messages.map((msg) => (
                <div key={msg.id}>
                  {msg.role === 'user' ? (
                    <div className="flex items-end justify-end gap-2.5">
                      <div className="max-w-[80%] rounded-2xl rounded-br-sm border border-[#252722]/8 bg-[#E9E4D8] px-4 py-3 text-[13.5px] leading-relaxed text-[#252722]">
                        {msg.text}
                      </div>
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#17241D] text-[10px] font-medium text-[#F2EFE7]">
                        {getInitials(user?.full_name)}
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#17241D]">
                        <svg
                          viewBox="0 0 24 24"
                          className="h-3.5 w-3.5"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M12 20V11"
                            stroke="#C96D4D"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                          />
                          <path
                            d="M12 12.5C12 8.2 8.9 5.5 4.5 5.5C4.5 9.8 7.6 12.5 12 12.5Z"
                            fill="#C96D4D"
                          />
                          <path
                            d="M12 11C12 6.8 15.1 4 19.5 4C19.5 8.2 16.4 11 12 11Z"
                            fill="#F2EFE7"
                          />
                        </svg>
                      </span>
                      <div className="min-w-0 max-w-[86%] flex-1">
                        {msg.text ? (
                          <div className="rounded-2xl rounded-tl-sm border border-[#252722]/8 bg-white px-4 py-3 text-[13.5px] leading-relaxed whitespace-pre-wrap text-[#252722] shadow-[0_1px_2px_rgba(23,36,29,0.03)]">
                            {renderRichInline(msg.text)}
                          </div>
                        ) : msg.streaming ? (
                          <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-[#252722]/8 bg-white px-4 py-3 text-xs text-[#5D6157]">
                            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#C96D4D]" />
                            Thinking...
                          </div>
                        ) : null}

                        <ToolActivityCard
                          items={msg.tools}
                          isStreaming={Boolean(msg.streaming)}
                        />

                        {msg.preview ? (
                          <div className="mt-3 rounded-xl border border-[#252722]/12 bg-white p-4">
                            <div className="flex items-baseline justify-between">
                              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#82867C]">
                                Order Preview · {msg.preview.restaurant_name}
                              </p>
                              <span className="text-xs text-[#5D6157]">
                                {msg.preview.eta_minutes} min ETA
                              </span>
                            </div>
                            <ul className="mt-2.5 space-y-1 text-xs text-[#252722]">
                              {msg.preview.items.map((item) => (
                                <li key={item.dish_id} className="flex justify-between">
                                  <span>
                                    {item.quantity}× {item.dish_name}
                                  </span>
                                  <span className="tabular-nums">{formatInr(item.line_total)}</span>
                                </li>
                              ))}
                            </ul>
                            <div className="mt-3 flex items-baseline justify-between border-t border-[#252722]/8 pt-2.5">
                              <span className="text-xs text-[#5D6157]">
                                Incl. {formatInr(msg.preview.delivery_fee)} delivery &amp;{' '}
                                {formatInr(msg.preview.tax)} GST
                              </span>
                              <span className="font-editorial tabular-nums text-2xl text-[#252722]">
                                {formatInr(msg.preview.total)}
                              </span>
                            </div>
                          </div>
                        ) : null}

                        {msg.confirmationPrompt ? (
                          <div
                            className={`mt-2.5 rounded-xl border px-4 py-3 text-xs ${
                              msg.confirmationPrompt.stage === 'AWAITING_HIGH_VALUE_CONFIRM'
                                ? 'border-[#C96D4D]/45 bg-[#F4E5DE]'
                                : 'border-[#3D5940]/25 bg-[#D9E1D5]/65'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 font-semibold text-[#252722]">
                              {msg.confirmationPrompt.stage === 'AWAITING_HIGH_VALUE_CONFIRM' ? (
                                <ShieldAlert className="h-3.5 w-3.5 text-[#C96D4D]" />
                              ) : null}
                              <span>
                                {msg.confirmationPrompt.stage === 'AWAITING_HIGH_VALUE_CONFIRM'
                                  ? 'High-value confirmation required (> ₹2,000)'
                                  : 'Explicit confirmation required before placing order'}
                              </span>
                            </div>
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              {msg.confirmationPrompt.stage === 'AWAITING_HIGH_VALUE_CONFIRM' ? (
                                <button
                                  type="button"
                                  disabled={isStreaming}
                                  onClick={() =>
                                    void sendMessage(
                                      `Yes, I approve ${formatInr(msg.confirmationPrompt?.total ?? 0)}`,
                                    )
                                  }
                                  className="rounded-lg bg-[#C96D4D] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#B45E40] disabled:opacity-50"
                                >
                                  Approve {formatInr(msg.confirmationPrompt.total ?? 0)}
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={isStreaming}
                                  onClick={() => void sendMessage('Yes, place the order')}
                                  className="rounded-lg bg-[#17241D] px-3 py-1.5 text-xs font-medium text-[#F2EFE7] transition hover:bg-[#203128] disabled:opacity-50"
                                >
                                  Yes, place the order
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isStreaming}
                                onClick={() => void sendMessage('Cancel')}
                                className="rounded-lg border border-[#252722]/15 bg-white px-3 py-1.5 text-xs font-medium text-[#252722] transition hover:bg-[#FAF8F3] disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : null}

                        {msg.placedOrder ? (
                          <div className="mt-2.5 flex items-center justify-between rounded-xl border border-[#3D5940]/25 bg-[#D9E1D5]/80 px-4 py-3 text-xs text-[#2E4631]">
                            <div>
                              <p className="font-semibold">
                                Order placed · {msg.placedOrder.id}
                              </p>
                              <p className="mt-0.5 tabular-nums">
                                Total {formatInr(msg.placedOrder.total)} · ETA{' '}
                                {msg.placedOrder.eta_minutes} min
                              </p>
                            </div>
                            <Link
                              href="/orders"
                              className="inline-flex items-center gap-1 rounded-lg bg-[#17241D] px-3 py-1.5 font-medium text-[#F2EFE7]"
                            >
                              Track
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                          </div>
                        ) : null}

                        {msg.error ? (
                          <p className="mt-2 rounded-lg bg-[#F4E5DE] px-3 py-2 text-xs text-[#85402A]">
                            {msg.error}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          <div ref={endRef} />
        </div>

        {/* Sticky Constraint Pills + Composer */}
        <div className="sticky bottom-14 z-20 mx-auto w-full max-w-[760px] bg-gradient-to-t from-[#F2EFE7] via-[#F2EFE7] via-75% to-transparent px-5 pt-5 pb-4 md:bottom-0 sm:px-8">
          {user ? (
            <div className="mb-2.5 flex flex-wrap items-center gap-2">
              {effectiveDiet ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#D9E1D5]/85 px-3 py-1 text-[11px] font-medium capitalize text-[#2E4631]">
                  <Leaf className="h-3 w-3" />
                  {effectiveDiet === 'veg' ? 'Vegetarian' : effectiveDiet}
                </span>
              ) : null}
              {effectiveAllergens.map((allergen) => (
                <span
                  key={allergen}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#F4E5DE] px-3 py-1 text-[11px] font-medium capitalize text-[#85402A]"
                >
                  <ShieldOff className="h-3 w-3" />
                  No {allergen}
                </span>
              ))}
              {activeMaxTotal ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8E3D7] px-3 py-1 text-[11px] font-medium tabular-nums text-[#252722]">
                  <Wallet className="h-3 w-3" />
                  Under {formatInr(activeMaxTotal)}
                </span>
              ) : null}
              {activeEta ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#E8E3D7] px-3 py-1 text-[11px] font-medium text-[#252722]">
                  <Clock className="h-3 w-3" />
                  {activeEta} Min
                </span>
              ) : null}
            </div>
          ) : null}

          {composerError ? (
            <p className="mb-2 rounded-lg bg-[#F4E5DE] px-3 py-1.5 text-xs text-[#85402A]">
              {composerError}
            </p>
          ) : null}

          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 rounded-2xl border border-[#252722]/12 bg-white px-3.5 py-2 shadow-[0_2px_10px_rgba(23,36,29,0.05)] focus-within:border-[#252722]/30"
          >
            <button
              type="button"
              onClick={() => router.push('/discover')}
              className="rounded-lg p-1.5 text-[#82867C] transition hover:bg-[#F2EFE7] hover:text-[#252722]"
              title="Browse restaurants"
              aria-label="Browse restaurants"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <input
              ref={inputRef}
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                user ? "Tell Genie what you're craving..." : 'Sign in to chat with Genie...'
              }
              disabled={isStreaming}
              className="min-w-0 flex-1 bg-transparent py-1.5 text-sm text-[#252722] placeholder:text-[#82867C] focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={isStreaming || !draft.trim()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#17241D] text-[#F2EFE7] transition duration-150 hover:bg-[#203128] disabled:opacity-40"
              aria-label="Send message"
            >
              <ArrowUpRight className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    </AppShell>
  );
}
