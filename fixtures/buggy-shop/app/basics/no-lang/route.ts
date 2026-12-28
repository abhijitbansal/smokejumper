/**
 * A document of its own, outside the layout. Planted: no `lang`, which axe reports, so `page-basics` must leave it to axe.
 * Its look-alikes for `page-basics`: no description and no icon, which a site on this machine does not need.
 */
export function GET(): Response {
  const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>No language here</title></head><body><main><h1>No language here</h1></main></body></html>';
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
