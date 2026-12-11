import { products } from '@/lib/catalog';

export async function GET(request: Request) {
  const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
  return Response.json(products.filter((p) => p.name.toLowerCase().includes(q)));
}
