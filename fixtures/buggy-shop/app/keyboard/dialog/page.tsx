import { KeysHeld } from '../keys-held';

/** Not a fault: an open dialog holds the Tab key. */
export default function KeyboardDialog() {
  return (
    <>
      <h1>Keyboard lab: a dialog</h1>
      <KeysHeld dialog="Newsletter" first="Yes, send it" second="No, thanks" />
    </>
  );
}
