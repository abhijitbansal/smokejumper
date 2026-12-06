import { useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router';
import { Docs } from './pages/Docs.jsx';
import { Home } from './pages/Home.jsx';
import { Pricing } from './pages/Pricing.jsx';
import { ProjectDetail, Projects } from './pages/Projects.jsx';
import { Reports } from './pages/Reports.jsx';
import { Settings } from './pages/Settings.jsx';
import { Status } from './pages/Status.jsx';
import { Team } from './pages/Team.jsx';

const NAV = [
  ['/', 'Home'],
  ['/pricing', 'Pricing'],
  ['/projects', 'Projects'],
  ['/reports', 'Reports'],
  ['/docs', 'Docs'],
  ['/status', 'Status'],
  ['/team', 'Team'],
  ['/settings', 'Settings'],
];

function CookieBanner() {
  const [open, setOpen] = useState(true);
  if (!open) return null;
  return (
    <aside className="cookie-banner" aria-label="Cookie consent">
      <p>We use cookies to remember your sign-in and to count visits. You can change this later in Settings.</p>
      <button type="button" className="button" onClick={() => setOpen(false)}>
        Accept cookies
      </button>
    </aside>
  );
}

export function App() {
  // The first page arrives with its data inlined; once it has rendered, the copy is dropped to free memory.
  useEffect(() => {
    delete window.__BOOT__;
  }, []);
  return (
    <>
      <header className="site-header">
        <Link to="/" className="brand">
          Fieldnotes
        </Link>
        <nav aria-label="Main">
          <ul>
            {NAV.map(([to, label]) => (
              <li key={to}>
                <Link to={to}>{label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/:id" element={<ProjectDetail />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/docs" element={<Docs />} />
          <Route path="/status" element={<Status />} />
          <Route path="/team" element={<Team />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
      <footer className="site-footer">
        <p>Fieldnotes keeps field work in one place.</p>
      </footer>
      <CookieBanner />
    </>
  );
}
