import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

// Planted case: simulates an expired login. It wants a cookie that `smokejumper/auth.setup.ts`
// never sets, so a run signed in as `user` is always bounced to /login (which answers 200).
const MEMBER_COOKIE = 'members-session';

export default async function Members() {
  const store = await cookies();
  if (!store.get(MEMBER_COOKIE)) redirect('/login');
  return <h1>Members area</h1>;
}
