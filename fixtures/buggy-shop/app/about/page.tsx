import Link from 'next/link';
import { ResizeDemo } from './resize-demo';

export default function About() {
  return (
    <>
      <h1>About</h1>
      <p>Buggy Shop sells outdoor gear and exists to give a QA tool something to test.</p>
      <p>
        <Link href="/perf">Perf lab</Link>
      </p>
      <p>
        <Link href="/security">Security lab</Link>
      </p>
      <p>
        <Link href="/content">Content lab</Link>
      </p>
      <p>
        <Link href="/basics">Basics lab</Link>
      </p>
      <p>
        <Link href="/keyboard">Keyboard lab</Link>
      </p>
      <ResizeDemo />
    </>
  );
}
