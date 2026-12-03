import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE, SESSION_VALUE } from '@/lib/products';

export default async function Account() {
  const store = await cookies();
  if (store.get(SESSION_COOKIE)?.value !== SESSION_VALUE) redirect('/login');
  return (
    <>
      <h1>Your account</h1>
      <p>Signed in as user@example.com.</p>
    </>
  );
}
