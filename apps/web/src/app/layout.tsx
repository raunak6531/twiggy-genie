import type { Metadata } from 'next';
import { DM_Serif_Display, Geist } from 'next/font/google';
import type { ReactNode } from 'react';
import { Providers } from '@/components/Providers';
import './globals.css';

const geistSans = Geist({
  subsets: ['latin'],
  variable: '--font-geist-sans',
  display: 'swap',
});

const dmSerifDisplay = DM_Serif_Display({
  subsets: ['latin'],
  weight: ['400'],
  style: ['normal', 'italic'],
  variable: '--font-dm-serif-display',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Twiggy — Food, without the friction.',
  description:
    'Editorial AI food ordering powered by MCP and Gemini with dietary, allergen, and budget guardrails.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${dmSerifDisplay.variable}`}>
      <body className="min-h-screen bg-[#F2EFE7] font-sans text-[#252722] antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
