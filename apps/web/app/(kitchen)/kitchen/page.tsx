import type { Metadata } from 'next';
import { KitchenApp } from '../../../components/restaurant/kitchen-app';

export const metadata: Metadata = { title: 'شاشة المطبخ' };

export default function KitchenPage() {
  return <KitchenApp />;
}
