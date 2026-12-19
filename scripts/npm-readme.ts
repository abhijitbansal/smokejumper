/** Where a file of this repository is read on GitHub. */
export const REPO_FILES = 'https://github.com/abhijitbansal/smokejumper/blob/main/';

/** A link target that already leaves the page or stays on it: a web or mail address, or an anchor. */
const KEPT = /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i;

const absolute = (target: string): string => (KEPT.test(target) ? target : `${REPO_FILES}${target}`);

/**
 * The README as the npm package ships it. The package lives in packages/cli, so npm resolves a
 * relative link against that folder, where there is no docs/: every link to a file of the
 * repository is pointed at the file on GitHub. Code fences are left as they are.
 */
export function npmReadme(markdown: string): string {
  let isFenced = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (line.startsWith('```')) isFenced = !isFenced;
      if (isFenced || line.startsWith('```')) return line;
      return line
        .replace(/\]\(([^)\s]+)\)/g, (_match, target: string) => `](${absolute(target)})`)
        .replace(/^(\[[^\]]+\]:\s+)(\S+)/, (_match, label: string, target: string) => `${label}${absolute(target)}`);
    })
    .join('\n');
}
