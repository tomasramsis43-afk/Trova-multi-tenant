import type { Metadata } from 'next';
import { PosApp } from '../../../components/pos/pos-app';

export const metadata: Metadata = { title: 'الكاشير' };

export default function PosPage() {
  return <PosApp />;
}
