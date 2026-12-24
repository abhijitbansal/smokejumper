// Self-test of the link preview rules. Run from site/:  node --test scripts/link-preview.selftest.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkPreview, pngSize } from './link-preview.mjs';

const page = (path, image = 'https://abhijitbansal.github.io/smokejumper/og.png') => `
  <meta
    name="description"
    content="d" />
  <meta property="og:type" content="website" /><meta property="og:title" content="t" /><meta property="og:description" content="d" />
  <meta property="og:url" content="https://abhijitbansal.github.io/smokejumper/${path}" />
  <meta property="og:image" content="${image}" /><meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" /><meta property="og:image:alt" content="a" />
  <meta name="twitter:card" content="summary_large_image" />`;

test('a complete page passes, also when a tag spans lines', () => {
  assert.deepEqual(checkPreview('index.html', page('')), []);
  assert.deepEqual(checkPreview('try.html', page('try.html')), []);
});
test('a relative picture address fails: a crawler does not resolve it', () => {
  assert.match(checkPreview('index.html', page('', './og.png')).join(), /og:image is "\.\/og\.png"/);
});
test('the address of another page fails', () => {
  assert.match(checkPreview('how.html', page('try.html')).join(), /og:url/);
});
test('a page with no tags names every missing one', () => {
  assert.equal(checkPreview('index.html', '<title>x</title>').length, 10);
});
test('the size comes from the PNG header, and another file has none', () => {
  const png = Buffer.alloc(24);
  png.write('\x89PNG', 0, 'latin1');
  png.writeUInt32BE(1200, 16);
  png.writeUInt32BE(630, 20);
  assert.deepEqual(pngSize(png), { width: 1200, height: 630 });
  assert.equal(pngSize(Buffer.from('not a picture, only text')), undefined);
});
