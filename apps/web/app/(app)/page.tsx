'use client';

import { Home } from '../../components/home/home';
import { useSession } from '../../lib/session';

export default function HomePage() {
  const { access } = useSession();
  // A company switch starts the page over, so one company's money never shows under another.
  return <Home key={access.companyId} />;
}
