import type { Metadata } from 'next';
import { HomePage } from './home-page';

// Served at `/` to visitors without a session (proxy.ts).
export const metadata: Metadata = {
  title: { absolute: 'Trova | نظام إدارة الشركات في السعودية ومصر' },
  description:
    'تروفا يجمع البيع والمخزون والرواتب والحسابات في مكان واحد للشركات في السعودية ومصر، مع تجربة مجانية 14 يومًا.',
  alternates: { canonical: '/' },
};

export default function WelcomePage() {
  return <HomePage />;
}
