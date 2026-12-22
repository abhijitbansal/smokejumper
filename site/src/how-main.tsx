import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { HowApp } from './how/HowApp';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/stages.css';
import './styles/sections.css';
import './styles/try.css';
import './styles/how.css';

// The reveal animation hides cards until a script shows them, so the class that turns it on is set here, by the
// module itself: when the module does not load (a blocked asset, a file opened from disk) the page stays readable.
document.documentElement.classList.add('js');

const root = document.getElementById('root');
if (!root) throw new Error('how.html has no #root');
const app = (
  <StrictMode>
    <HowApp />
  </StrictMode>
);
// The built page carries the whole text already (scripts/prerender-try.mjs), so it only needs to wake up.
if (root.hasChildNodes()) hydrateRoot(root, app);
else createRoot(root).render(app);
