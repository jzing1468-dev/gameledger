import { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import Home from './pages/Home';
import Join from './pages/Join';
import Room from './pages/Room';
import Admin from './pages/Admin';
import Logout from './pages/Logout';
import { api, AUTH_SERVICE } from './api';
import { I18nProvider, useI18n } from './i18n';

function Layout() {
  const { setLang, t } = useI18n();
  const [loggedIn, setLoggedIn] = useState(false);
  const [canAccessAdmin, setCanAccessAdmin] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('gameledger_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const location = useLocation();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('gameledger_theme', theme);
    } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((user) => {
        if (!cancelled) {
          setLoggedIn(Boolean(user?.role));
          setCanAccessAdmin(user?.role === 'admin' || user?.role === 'group_admin');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoggedIn(false);
          setCanAccessAdmin(false);
        }
      })
      .finally(() => {
        if (!cancelled) setAuthChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [location.pathname]);

  const loginUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/admin')}`;

  return (
    <div className="app">
      <header className="app-shell-nav">
        <Link to="/" className="app-shell-brand">
          <span>🎲</span>
          <span>GameLedger</span>
        </Link>
        <nav className="app-shell-actions" aria-label="Primary navigation">
          {location.pathname !== '/' && (
            <Link to="/" className="shell-pill-btn">{t('nav.home')}</Link>
          )}
          {authChecked && canAccessAdmin && location.pathname !== '/admin' && (
            <Link to="/admin" className="shell-pill-btn">{t('nav.admin')}</Link>
          )}
          <button
            type="button"
            className="shell-pill-btn"
            onClick={() => setLang((l) => (l === 'zh' ? 'en' : 'zh'))}
          >
            {t('nav.langToggle')}
          </button>
          <button
            type="button"
            className="shell-pill-btn"
            onClick={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? t('nav.light') : t('nav.dark')}
          </button>
          {authChecked && (loggedIn ? (
            <Link to="/logout" className="shell-pill-btn">{t('nav.logout')}</Link>
          ) : (
            <a href={loginUrl} className="shell-pill-btn">{t('nav.login')}</a>
          ))}
        </nav>
      </header>

      <main>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/join/:token" element={<Join />} />
          <Route path="/room/:code" element={<Room />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/logout" element={<Logout />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <BrowserRouter>
        <Layout />
      </BrowserRouter>
    </I18nProvider>
  );
}
