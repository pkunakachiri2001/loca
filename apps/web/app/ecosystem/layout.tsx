import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: {
    absolute: 'ParentaNova — Everyday life, connected',
  },
  description:
    'One connected ecosystem for everyday life for an everyday family. Discover ParentaNova.',
};

export const viewport: Viewport = {
  themeColor: '#101f38',
};

export default function EcosystemLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
