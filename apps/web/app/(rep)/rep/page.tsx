import type { Metadata } from 'next';
import { RepApp } from '../../../components/rep/rep-app';

export const metadata: Metadata = { title: 'المندوب' };

export default function RepPage() {
  return <RepApp />;
}
