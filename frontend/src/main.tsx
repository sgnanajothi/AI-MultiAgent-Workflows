import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DevelopmentDashboard } from './DevelopmentDashboard';
import { UsersPage } from './UsersPage';
import './styles.css';
import './development-dashboard.css';

const healthLabels = {
  checking: 'Checking connection',
  healthy: 'Operational',
  unavailable: 'Unavailable',
};

function HealthDashboard() {
  const [health, setHealth] = useState<keyof typeof healthLabels>('checking');
  const [check, setCheck] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    async function checkHealth() {
      try {
        const response = await fetch('/health', { signal: controller.signal });
        const body = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) {
          setHealth(body?.status === 'ok' ? 'healthy' : 'unavailable');
        }
      } catch {
        if (!controller.signal.aborted) setHealth('unavailable');
      }
    }

    void checkHealth();
    return () => controller.abort();
  }, [check]);

  return (
    <main>
      <h1>API health</h1>
      <div className="cards">
        <section className="card" aria-labelledby="api-title">
          <h2 id="api-title">Backend API</h2>
          <p className="status" data-health={health} role="status">
            <span aria-hidden="true" />
            {healthLabels[health]}
          </p>
          <button disabled={health === 'checking'} onClick={() => {
            setHealth('checking');
            setCheck(check + 1);
          }}>
            Recheck API
          </button>
        </section>
      </div>
    </main>
  );
}

function App() {
  const view = new URLSearchParams(window.location.search).get('view');
  const activeView = view === 'users' || view === 'health' ? view : 'dashboard';

  return (
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <a className="workspace-brand" href="/">
          <span aria-hidden="true">AI</span>
          <strong>Multi-Agent<br />Development Platform</strong>
        </a>
        <nav aria-label="Main navigation" className="workspace-nav">
          <a href="/" aria-current={activeView === 'dashboard' ? 'page' : undefined}>Dashboard</a>
          <a href="/?view=users" aria-current={activeView === 'users' ? 'page' : undefined}>Users</a>
          <a href="/?view=health" aria-current={activeView === 'health' ? 'page' : undefined}>API health</a>
        </nav>
      </aside>
      {activeView === 'users' && <UsersPage />}
      {activeView === 'health' && <HealthDashboard />}
      {activeView === 'dashboard' && <DevelopmentDashboard />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
