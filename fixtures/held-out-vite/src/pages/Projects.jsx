import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';

export function Projects() {
  const [projects, setProjects] = useState(null);
  const [stock, setStock] = useState('checking');
  useEffect(() => {
    const { apiOrigin } = window.__RUNTIME__;
    fetch(`${apiOrigin}/api/projects`)
      .then((res) => res.json())
      .then(setProjects);
    // The inventory service is down; the page says so instead of failing.
    fetch(`${apiOrigin}/api/inventory`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('inventory unavailable'))))
      .then(() => setStock('in stock'))
      .catch(() => setStock('unavailable'));
  }, []);
  return (
    <>
      <h1>Projects</h1>
      <p>
        Sample kit inventory: <strong>{stock}</strong>
      </p>
      {projects === null ? (
        <p>Loading projects</p>
      ) : (
        <ul className="projects">
          {projects.map((p) => (
            <li key={p.id}>
              <Link to={`/projects/${p.id}`}>{p.name}</Link>
            </li>
          ))}
        </ul>
      )}
      <p>
        Office staff manage access in the <a href="/admin">Admin console</a>.
      </p>
    </>
  );
}

export function ProjectDetail() {
  const { id } = useParams();
  return (
    <>
      <h1>Project {id}</h1>
      <p>Notes, samples and surveys for this project appear here.</p>
      <p>
        <Link to="/projects">Back to all projects</Link>
      </p>
    </>
  );
}
