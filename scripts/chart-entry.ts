/**
 * The parts of Chart.js that `report.html` draws with (D415), and the one global they are set on. Only the generator bundles this
 * file (`chart-bundle.ts`); nothing imports it, so the library never becomes a dependency of a package.
 */
import { BarController, BarElement, CategoryScale, Chart, Legend, LinearScale, LineController, LineElement, PointElement, Tooltip } from 'chart.js';

Chart.register(BarController, BarElement, CategoryScale, Legend, LinearScale, LineController, LineElement, PointElement, Tooltip);
(globalThis as { SJChart?: typeof Chart }).SJChart = Chart;
