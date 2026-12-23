import { Suspense } from 'react';
import { GenieChat } from '@/components/GenieChat';

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-[#F2EFE7] text-sm text-[#5D6157]">
          Loading Twiggy...
        </div>
      }
    >
      <GenieChat />
    </Suspense>
  );
}
