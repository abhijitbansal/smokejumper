import { describe, expect, it } from 'vitest';
import { withoutMachinePaths } from '../src/commands/machine-paths';

const RUN = '/Users/pat/work/shop/.smokejumper/runs/20261219-a1b2';
const places = { runDirs: [RUN], home: '/Users/pat' };

describe('withoutMachinePaths', () => {
  it('names a file of the run from the run folder', () => {
    expect(withoutMachinePaths(`- screen: ${RUN}/screenshots/home@375.png`, places)).toBe('- screen: ./screenshots/home@375.png');
  });

  it('names the run folder itself, in quotes and at the end of a line', () => {
    expect(withoutMachinePaths(`{"runDir":"${RUN}"}\ncd ${RUN}\n`, places)).toBe('{"runDir":"."}\ncd .\n');
  });

  it('shortens another folder of the user to the home sign', () => {
    expect(withoutMachinePaths('config: /Users/pat/work/shop/smokejumper.config.ts', places)).toBe('config: ~/work/shop/smokejumper.config.ts');
  });

  it('takes no folder whose name only begins the same', () => {
    const text = `${RUN}c3/pack.md and /Users/patricia/notes and https://shop.example/Users/pat/orders`;
    expect(withoutMachinePaths(text, places)).toBe('~/work/shop/.smokejumper/runs/20261219-a1b2c3/pack.md and /Users/patricia/notes and https://shop.example/Users/pat/orders');
  });

  it('finds a Windows path as JSON writes it, and as text', () => {
    const windows = { runDirs: ['C:\\Users\\pat\\runs\\r1'], home: 'C:\\Users\\pat' };
    expect(withoutMachinePaths(JSON.stringify({ at: 'C:\\Users\\pat\\runs\\r1\\pack.md' }), windows)).toBe(JSON.stringify({ at: '.\\pack.md' }));
    expect(withoutMachinePaths('C:\\Users\\pat\\other', windows)).toBe('~\\other');
  });

  it('finds a path after a line break that JSON writes as two characters, and in a file address', () => {
    expect(withoutMachinePaths(JSON.stringify({ text: `see\n${RUN}/pack.md.` }), places)).toBe(JSON.stringify({ text: 'see\n./pack.md.' }));
    expect(withoutMachinePaths(`file://${RUN}/report.html`, places)).toBe('file://./report.html');
  });

  it.each([
    ['a file that a dev server serves from outside its root', 'http://localhost:5173/@fs/Users/pat/lib/x.js', 'http://localhost:5173/@fs~/lib/x.js'],
    ['the same with one slash more', '/@fs//Users/pat/x.js', '/@fs/~/x.js'],
    ['a link into another editor', 'cursor://file/Users/pat/x.ts', 'cursor://file~/x.ts'],
    ['a source map', 'webpack:///Users/pat/lib/x.js and webpack-internal:////Users/pat/y.js', 'webpack://~/lib/x.js and webpack-internal:///~/y.js'],
    ['a link into an editor', 'vscode://file/Users/pat/x.ts:3', 'vscode://file~/x.ts:3'],
    ['a file address with a host', 'file://localhost/Users/pat/x', 'file://localhost~/x'],
    ['an encoded value', '/__open-in-editor?file=%2FUsers%2Fpat%2Fx.ts and %2fUsers%2fpat%2fx', '/__open-in-editor?file=~%2Fx.ts and ~%2fx'],
    ['a coloured line of a terminal', '\u001b[31m/Users/pat/x\u001b[0m', '\u001b[31m~/x\u001b[0m'],
    ['the same as JSON writes it', JSON.stringify('\u001b[31m/Users/pat/x'), JSON.stringify('\u001b[31m~/x')],
  ])('finds a path in %s', (_what, text, clean) => {
    expect(withoutMachinePaths(text, places)).toBe(clean);
  });

  it('finds a Windows path with the slashes of an address', () => {
    const windows = { runDirs: [], home: 'C:\\Users\\pat' };
    expect(withoutMachinePaths('/@fs/C:/Users/pat/x.js file:///C:/Users/pat/y C:/Users/pat/z ?file=C%3A%2FUsers%2Fpat%2Fv', windows)).toBe('/@fs/~/x.js file:///~/y ~/z ?file=~%2Fv');
  });

  it('finds the home folder also when it is given with a slash at its end', () => {
    expect(withoutMachinePaths('/Users/pat/x and /Users/pat', { runDirs: [], home: '/Users/pat/' })).toBe('~/x and ~');
  });

  it('finds a folder with a space as an address writes it', () => {
    expect(withoutMachinePaths('file:///Users/pat%20lee/x', { runDirs: [], home: '/Users/pat lee' })).toBe('file://~/x');
  });

  it('names a project outside the home folder as one', () => {
    const outside = { runDirs: ['/srv/shop/.smokejumper/runs/r1'], home: '/home/pat', projects: ['/srv/shop'] };
    expect(withoutMachinePaths('/srv/shop/.smokejumper/runs/r1/pack.md, /srv/shop/app.ts and /srv/shopping', outside)).toBe('./pack.md, [project]/app.ts and /srv/shopping');
  });

  it('names a project inside the home folder from the home folder', () => {
    expect(withoutMachinePaths('/Users/pat/work/shop/app.ts', { ...places, projects: ['/Users/pat/work/shop'] })).toBe('~/work/shop/app.ts');
  });

  // the home of a user that stands for no person, which an app may well have as a route
  it.each(['/home/node', '/home/user', '/var/www'])('leaves a route alone when the home folder is %s', (home) => {
    const text = `{"route":"${home}","message":"GET ${home}/orders 404","next":"%2Fdocs${home.replaceAll('/', '%2F')}"}`;
    expect(withoutMachinePaths(text, { runDirs: [], home })).toBe(text);
  });

  // such a home names no user, and an app has pages of the same name
  it.each(['/', '/app', '/root', 'C:\\'])('leaves the text alone when the home folder is %s', (home) => {
    const text = '/app and /app/settings, /root/x, C:\\shop';
    expect(withoutMachinePaths(text, { runDirs: [], home })).toBe(text);
  });
});
