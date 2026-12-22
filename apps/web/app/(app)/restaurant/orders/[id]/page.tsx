'use client';

import { useParams } from 'next/navigation';
import { OrderScreen } from '../../../../../components/restaurant/order-screen';

export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  return <OrderScreen key={id} id={id} />;
}
