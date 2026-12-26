'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowUpRight,
  Clock,
  Flame,
  History,
  Leaf,
  Paperclip,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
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
  memoryUsed?: boolean;
  error?: string;
  streaming?: boolean;
}

const SUGGESTION_CARDS = [
  {
    eyebrow: 'Under ₹300 · 30 min',
    prompt: 'Find me something spicy under ₹300, vegetarian, no peanuts, within 30 minutes.',
    icon: Flame,
  },
  {
    eyebrow: 'Top-rated nearby',
    prompt: 'Show top-rated South Indian restaurants open now.',
    icon: Sparkles,
  },
  {
    eyebrow: 'Strict dietary',
    prompt: 'Get me a light Jain lunch without gluten.',
    icon: Leaf,
  },
  {
    eyebrow: 'Live tracking',
    prompt: 'Track my most recent order.',
    icon: ReceiptText,
  },
] as const;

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
              if (event.data.memory_used === true) {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantMsgId ? { ...m, memoryUsed: true } : m,
                  ),
                );
              }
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
              const memUsed = event.data.memory_used === true;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantMsgId
                    ? { ...m, streaming: false, ...(memUsed ? { memoryUsed: true } : {}) }
                    : m,
                ),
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
      <div className="relative flex min-h-[calc(100vh-3.75rem)] flex-col">
        {/* Compact active conversation header — hero steps aside once chat begins */}
        {messages.length > 0 ? (
          <div className="sticky top-[57px] z-20 border-b border-[#252722]/7 bg-[#F2EFE7]/92 px-5 py-2.5 backdrop-blur-sm sm:px-8">
            <div className="mx-auto flex w-full max-w-[740px] items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#17241D]">
                  <Sparkles className="h-3 w-3 text-[#C96D4D]" />
                </span>
                <p className="truncate text-xs font-medium text-[#252722]">
                  Genie concierge
                  <span className="ml-2 font-normal text-[#787D72]">
                    {user?.city ? `· ${user.city}` : ''}
                    {effectiveDiet ? ` · ${effectiveDiet === 'veg' ? 'Vegetarian' : effectiveDiet}` : ''}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={startNewChat}
                className="shrink-0 rounded-lg border border-[#252722]/12 bg-white px-2.5 py-1 text-[11px] font-medium text-[#565A50] transition hover:border-[#252722]/25 hover:text-[#252722]"
              >
                New chat
              </button>
            </div>
          </div>
        ) : null}

        {/* Scrollable Conversation / Welcome Area */}
        <div className="relative z-10 mx-auto flex w-full max-w-[880px] flex-1 flex-col px-4 pt-3.5 pb-4 sm:px-8 sm:pt-5 lg:pt-4 lg:pb-2">
          {messages.length === 0 ? (
            <div className="my-auto py-0.5 sm:py-1.5">
              {/* Editorial split hero — ~58% text / ~42% imagery with ONE responsive Image node */}
              <div className="grid items-stretch overflow-hidden rounded-[22px] border border-[#252722]/10 bg-white shadow-[var(--shadow-card)] lg:grid-cols-[1.38fr_1fr]">
                <div className="flex flex-col justify-between p-4 sm:p-6 lg:px-7 lg:py-6">
                  <div>
                    <p className="inline-flex items-center gap-1.5 text-[10.5px] font-medium uppercase tracking-[0.16em] text-[#A65134]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#C96D4D]" />
                      Twiggy Genie{user?.city ? ` · ${user.city}` : ''}
                    </p>
                    <h1 className="font-editorial mt-2 text-balance text-[28px] leading-[1.12] text-[#17241D] sm:text-[35px] lg:text-[34px] min-[1380px]:text-[42px]">
                      Hi {firstName}, what sounds{' '}
                      <span className="italic text-[#C96D4D]">good</span> today?
                    </h1>
                    <p className="mt-2.5 max-w-[44ch] text-[13px] leading-relaxed text-[#565A50] sm:text-[13.5px]">
                      Order from local kitchens using plain language — every recommendation is
                      checked live against your diet, allergens, budget, and delivery window.
                    </p>
                  </div>

                  {!user && !authLoading ? (
                    <div className="mt-4 flex flex-wrap items-center gap-2.5 sm:mt-5 sm:gap-3">
                      <Link
                        href="/login"
                        className="inline-flex min-h-[42px] items-center rounded-xl bg-[#17241D] px-5 py-2.5 text-sm font-medium text-[#F2EFE7] transition hover:bg-[#203128]"
                      >
                        Sign in to order
                      </Link>
                      <Link
                        href="/register"
                        className="inline-flex min-h-[42px] items-center rounded-xl border border-[#252722]/14 bg-[#F7F5F0] px-5 py-2.5 text-sm font-medium text-[#252722] transition hover:bg-[#EAE4D8]"
                      >
                        Create account
                      </Link>
                      <Link
                        href="/discover"
                        className="px-2 py-2 text-sm font-medium text-[#A65134] underline-offset-4 hover:underline"
                      >
                        Explore menus →
                      </Link>
                    </div>
                  ) : (
                    <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[#252722]/8 pt-3 text-[11px] text-[#565A50] lg:mt-5 lg:pt-3.5 lg:text-[11.5px]">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5 text-[#2E4631]" />
                        Diet &amp; allergen enforced
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <Sparkles className="h-3.5 w-3.5 text-[#C96D4D]" />
                        Live MCP ordering tools
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <ReceiptText className="h-3.5 w-3.5 text-[#565A50]" />
                        Confirm before placing
                      </span>
                    </div>
                  )}
                </div>

                {/* Single responsive editorial food photo slot (compact strip on mobile, ~42% right column on desktop) */}
                <div className="relative h-[92px] overflow-hidden bg-[#17241D] sm:h-[120px] lg:h-auto lg:min-h-[224px]">
                  <Image
                    src="/images/hero-editorial.jpg"
                    alt="Roasted heirloom tomatoes with fresh basil in a ceramic bowl"
                    fill
                    priority
                    sizes="(max-width: 1023px) 100vw, 420px"
                    className="origin-top-right scale-[1.12] object-cover object-[96%_18%]"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#17241D]/88 via-[#17241D]/40 to-transparent px-4 py-2.5 lg:p-5">
                    <p className="hidden text-[10px] font-medium uppercase tracking-[0.14em] text-[#D9E1D5] lg:block">
                      Curated · Verified
                    </p>
                    <p className="text-[11px] font-medium leading-snug text-[#F2EFE7] lg:font-editorial lg:mt-1 lg:text-[17px]">
                      Thoughtful ordering, backed by server-side safety.
                    </p>
                  </div>
                </div>
              </div>

              {/* Purposeful 2×2 starter prompt cards */}
              {user ? (
                <div className="mt-3 lg:mt-3.5">
                  <p className="mb-1.5 px-1 text-[10.5px] font-medium uppercase tracking-[0.14em] text-[#787D72] lg:mb-2">
                    Try asking Genie
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 sm:gap-2.5">
                    {SUGGESTION_CARDS.map(({ eyebrow, prompt, icon: Icon }) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendMessage(prompt)}
                        className="group flex items-start gap-2.5 rounded-2xl border border-[#252722]/10 bg-white px-3 py-2.5 text-left transition duration-150 hover:-translate-y-0.5 hover:border-[#C96D4D]/45 hover:shadow-[var(--shadow-card)] sm:gap-3 sm:px-3.5 sm:py-2.5"
                      >
                        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-[#F7F5F0] text-[#C96D4D] transition group-hover:bg-[#F4E6DF] sm:h-8 sm:w-8">
                          <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[10px] font-medium uppercase tracking-[0.1em] text-[#787D72] sm:text-[10.5px]">
                            {eyebrow}
                          </span>
                          <span className="mt-0.5 block text-[12.5px] leading-snug text-[#252722] sm:text-[13px]">
                            {prompt}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {loadingConv ? (
            <div className="mx-auto w-full max-w-[740px] space-y-3 py-6">
              <div className="ml-auto h-12 w-2/3 animate-pulse rounded-2xl bg-[#E7E1D4]" />
              <div className="h-20 w-3/4 animate-pulse rounded-2xl bg-white/85" />
            </div>
          ) : (
            <div className="mx-auto w-full max-w-[740px] space-y-5">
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
                        {msg.memoryUsed ? (
                          <p className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-[#3D5940]/15 bg-[#E9EFE6] px-2.5 py-0.5 text-[10.5px] font-medium text-[#2E4631]">
                            <History className="h-3 w-3" />
                            Based on your past orders
                          </p>
                        ) : null}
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

        {/* Sticky Constraint Pills + Refined Composer (clear flow spacing on mobile & laptop) */}
        <div className="sticky bottom-14 z-20 mt-auto w-full bg-gradient-to-t from-[#F2EFE7] via-[#F2EFE7] via-86% to-transparent px-4 pt-3 pb-3 md:bottom-0 sm:px-8 lg:pt-3.5 lg:pb-3.5">
          <div className="mx-auto w-full max-w-[880px]">
          {user ? (
            <div className="mb-2.5 flex flex-wrap items-center gap-1.5">
              {effectiveDiet ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2E4631]/12 bg-[#E9EFE6] px-2.5 py-1 text-[11px] font-medium capitalize text-[#2E4631]">
                  <Leaf className="h-3 w-3" />
                  {effectiveDiet === 'veg' ? 'Vegetarian' : effectiveDiet}
                </span>
              ) : null}
              {effectiveAllergens.map((allergen) => (
                <span
                  key={allergen}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#C96D4D]/22 bg-[#F4E6DF] px-2.5 py-1 text-[11px] font-medium capitalize text-[#85402A]"
                >
                  <ShieldOff className="h-3 w-3" />
                  No {allergen.replace('_', ' ')}
                </span>
              ))}
              {activeMaxTotal ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#252722]/10 bg-white/85 px-2.5 py-1 text-[11px] font-medium tabular-nums text-[#252722]">
                  <Wallet className="h-3 w-3 text-[#787D72]" />
                  Under {formatInr(activeMaxTotal)}
                </span>
              ) : null}
              {activeEta ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#252722]/10 bg-white/85 px-2.5 py-1 text-[11px] font-medium tabular-nums text-[#252722]">
                  <Clock className="h-3 w-3 text-[#787D72]" />
                  {activeEta} min
                </span>
              ) : null}
            </div>
          ) : null}

          {composerError ? (
            <p className="mb-2 rounded-lg border border-[#C96D4D]/25 bg-[#F4E6DF] px-3 py-1.5 text-xs text-[#85402A]">
              {composerError}
            </p>
          ) : null}

          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 rounded-2xl border border-[#252722]/12 bg-white px-3 py-2 shadow-[var(--shadow-composer)] transition focus-within:border-[#C96D4D]/55"
          >
            <button
              type="button"
              onClick={() => router.push('/discover')}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#787D72] transition hover:bg-[#F7F5F0] hover:text-[#252722]"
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
              className="min-w-0 flex-1 bg-transparent py-2 text-[14px] text-[#252722] placeholder:text-[#787D72] focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={isStreaming || !draft.trim()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#17241D] text-[#F2EFE7] transition duration-150 hover:bg-[#203128] disabled:opacity-35"
              aria-label="Send message"
            >
              <ArrowUpRight className="h-[18px] w-[18px]" />
            </button>
          </form>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
