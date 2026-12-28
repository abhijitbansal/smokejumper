import { KeysHeld } from '../keys-held';

/** Planted: a widget that is no dialog keeps the Tab key. */
export default function KeyboardTrap() {
  return (
    <>
      <h1>Keyboard lab: a widget</h1>
      <KeysHeld first="Smaller text" second="Larger text" />
    </>
  );
}
