'use client';

import { useState } from 'react';
import { AlertCircle, Check, ChevronDown, ChevronUp, Loader2, Sparkles } from 'lucide-react';

export interface ToolTraceItem {
  id: string;
  toolName: string;
  status: 'running' | 'completed' | 'error';
  latencyMs?: number;
}

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Searching restaurants',
  get_menu: 'Reading menu & filters',
  add_to_cart: 'Updating cart',
  view_cart: 'Checking live cart',
  preview_order: 'Verifying order preview',
  place_order: 'Placing order',
  track_order: 'Checking order status',
  cancel_order: 'Cancelling order',
};

export function ToolActivityCard({
  items,
  isStreaming = false,
  defaultExpanded = true,
}: {
  items: ToolTraceItem[];
  isStreaming?: boolean;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  if (items.length === 0) return null;

  const hasError = items.some((i) => i.status === 'error');
  const running = isStreaming || items.some((i) => i.status === 'running');

  return (
    <div className="mt-2.5 rounded-xl border border-[#252722]/10 bg-[#FAF8F3] px-4 py-3">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between text-left"
      >
        <span className="inline-flex items-center gap-2 text-xs font-medium text-[#252722]">
          <Sparkles className="h-3.5 w-3.5 text-[#C96D4D]" />
          <span>
            {running
              ? 'Genie is working...'
              : hasError
                ? `Completed with safety check (${items.length} step${items.length > 1 ? 's' : ''})`
                : `Checked ${items.length} MCP step${items.length > 1 ? 's' : ''}`}
          </span>
        </span>
        <span className="text-[#5D6157]">
          {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>

      {expanded ? (
        <div className="mt-3">
          <ol className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-start sm:gap-x-4 sm:gap-y-3">
            {items.map((item, idx) => {
              const label = TOOL_LABELS[item.toolName] ?? item.toolName;
              const isLast = idx === items.length - 1;
              return (
                <li key={item.id} className="flex items-start gap-2.5 sm:flex-col sm:gap-0">
                  <div className="flex items-center gap-2">
                    {item.status === 'completed' ? (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#17241D] text-[#F2EFE7]">
                        <Check className="h-3 w-3" />
                      </span>
                    ) : item.status === 'error' ? (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#C96D4D] text-white">
                        <AlertCircle className="h-3 w-3" />
                      </span>
                    ) : (
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[#C96D4D]/40 bg-white text-[#C96D4D]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                      </span>
                    )}
                    {!isLast ? (
                      <span className="hidden h-px w-8 bg-[#252722]/15 sm:inline-block" />
                    ) : null}
                  </div>
                  <div className="min-w-0 sm:mt-1.5">
                    <p className="text-[11px] font-medium leading-tight text-[#252722]">
                      {label}
                    </p>
                    <p className="truncate text-[10px] text-[#82867C]">
                      <code>{item.toolName}</code>
                      {item.latencyMs !== undefined ? ` · ${item.latencyMs}ms` : ''}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
