import type { OrderStatus } from '@twiggy/shared';
import { Check, XCircle } from 'lucide-react';
import type { OrderEventRecord } from '@/lib/types';

const STEPS: Array<{ status: OrderStatus; label: string }> = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'PREPARING', label: 'Preparing' },
  { status: 'OUT_FOR_DELIVERY', label: 'On the way' },
  { status: 'DELIVERED', label: 'Delivered' },
];

export function OrderTimeline({
  status,
  events,
}: {
  status: OrderStatus;
  events: OrderEventRecord[];
}) {
  if (status === 'CANCELLED') {
    const cancelEvent = events.find((e) => e.status === 'CANCELLED');
    return (
      <div className="rounded-xl border border-[#C96D4D]/35 bg-[#F4E5DE]/80 px-4 py-3 text-sm text-[#7D3A24]">
        <div className="flex items-center gap-2 font-medium">
          <XCircle className="h-4 w-4 text-[#C96D4D]" />
          <span>Order Cancelled</span>
        </div>
        {cancelEvent ? (
          <p className="mt-1 pl-6 text-xs text-[#85402A]">
            {cancelEvent.note ?? 'Cancelled by user.'} ·{' '}
            {new Date(cancelEvent.created_at).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </p>
        ) : null}
      </div>
    );
  }

  const activeIdx = STEPS.findIndex((s) => s.status === status);
  const eventMap = new Map(events.map((e) => [e.status, e]));

  return (
    <ol className="grid grid-cols-5 gap-2">
      {STEPS.map((step, idx) => {
        const done = idx <= activeIdx;
        const event = eventMap.get(step.status);
        return (
          <li key={step.status} className="flex flex-col items-start">
            <div className="flex w-full items-center gap-1.5">
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] transition ${
                  done
                    ? 'bg-[#17241D] text-[#F2EFE7]'
                    : 'border border-[#252722]/15 bg-white text-[#82867C]'
                }`}
              >
                {done ? <Check className="h-3.5 w-3.5" /> : idx + 1}
              </span>
              {idx < STEPS.length - 1 ? (
                <span
                  className={`h-px flex-1 ${
                    idx < activeIdx ? 'bg-[#17241D]' : 'bg-[#252722]/12'
                  }`}
                />
              ) : null}
            </div>
            <span
              className={`mt-1.5 text-[11px] font-medium ${
                done ? 'text-[#252722]' : 'text-[#82867C]'
              }`}
            >
              {step.label}
            </span>
            {event ? (
              <span className="text-[10px] tabular-nums text-[#82867C]">
                {new Date(event.created_at).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                  second: '2-digit',
                })}
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
