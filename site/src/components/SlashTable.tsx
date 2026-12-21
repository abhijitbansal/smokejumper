import { slash } from '../content';

/**
 * Which way of installing gives which slash command names (docs/cli.md, "skills"). Shared by both pages. The wrapper
 * scrolls sideways on a phone, so it can take the keyboard focus.
 */
export function SlashTable() {
  return (
    <div className="names" role="region" aria-label={slash.tableLabel} tabIndex={0}>
      <table>
        <caption>{slash.tableLabel}</caption>
        <thead>
          <tr>
            {slash.columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {slash.rows.map(([how, skill, commands]) => (
            <tr key={how}>
              <th scope="row">{how}</th>
              <td>{skill}</td>
              <td>{commands}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
