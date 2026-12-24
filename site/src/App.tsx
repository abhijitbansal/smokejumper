import { useEffect } from 'react';
import { Nav } from './components/Nav';
import { jumpToHash, startScroll } from './lib/engine';
import { Drop } from './scene/Drop';
import { Cli } from './sections/Cli';
import { Compare } from './sections/Compare';
import { Gate } from './sections/Gate';
import { Install } from './sections/Install';
import { Perf } from './sections/Perf';
import { Report } from './sections/Report';
import { Review } from './sections/Review';
import { Safety } from './sections/Safety';
import { Specs } from './sections/Specs';
import { Tested } from './sections/Tested';

export function App() {
  useEffect(() => {
    const stop = startScroll();
    jumpToHash();
    return stop;
  }, []);
  return (
    <>
      <Nav />
      <main id="top">
        <Drop />
        <Gate />
        <Review />
        <Report />
        <Specs />
        <Safety />
        <Perf />
        <Cli />
        <Compare />
        <Tested />
        <Install />
      </main>
    </>
  );
}
