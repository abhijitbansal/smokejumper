import { QuickSpinner } from './quick-spinner';

/** The content lab: one planted fault for each rule of the `content` check, and a look-alike for each that is no fault. */
export default function Content() {
  return (
    <>
      <h1>Content lab</h1>
      <h2>Faults</h2>
      {/* planted: raw-value */}
      <p>Cart total: $NaN</p>
      {/* planted: placeholder-text */}
      <p>{'Welcome back, {{firstName}}!'}</p>
      {/* planted: translation-key */}
      <p>cart.summary.title</p>
      {/* planted: stuck-loading */}
      <div id="stuck-spinner" className="spinner" />

      <h2>Look-alikes</h2>
      {/* trap: raw-value, a sentence about the word */}
      <p>A size stays undefined until you pick one.</p>
      {/* trap: placeholder-text, a sentence about the mark */}
      <p>{'Use {{firstName}} in a subject to insert the name.'}</p>
      {/* trap: translation-key, a file name */}
      <p>cart.summary.json</p>
      {/* trap: stuck-loading, a spinner that goes away */}
      <QuickSpinner />
    </>
  );
}
