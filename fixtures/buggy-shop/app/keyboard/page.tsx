import Link from 'next/link';
import { KeyboardDemo } from './keyboard-demo';

export default function Keyboard() {
  return (
    <>
      <h1>Keyboard lab</h1>
      <KeyboardDemo />
      <p>
        <Link href="/keyboard/trap">A widget that keeps the Tab key</Link>
      </p>
      <p>
        <Link href="/keyboard/dialog">A dialog that holds the Tab key</Link>
      </p>
    </>
  );
}
