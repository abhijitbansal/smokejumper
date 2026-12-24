import { renderHtml as drawn } from '@smokejumper/report';
import { withoutTerminalControls } from './text';

// The C0 controls that are not a tab or a line end: ESC starts a command of a terminal that shows the file
const OTHER_C0 = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]+/g;

/**
 * `report.html` without what a terminal line of this tool drops too: a direction mark of a route or a finding would turn
 * the order of the letters after it, so one address could look like another. Every writer of the page takes it from here.
 */
export const renderHtml: typeof drawn = (...args) => withoutTerminalControls(drawn(...args)).replace(OTHER_C0, ' ');
