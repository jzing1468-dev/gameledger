import { useState, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import Home from './pages/Home';
import Join from './pages/Join';
import Room from './pages/Room';
import Admin from './pages/Admin';
import Logout from './pages/Logout';
import { api, AUTH_SERVICE } from './api';
import { I18nProvider, useI18n } from './i18n';
import { BrandMarkIcon } from './components/Icons';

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
  const prevPathRef = useRef(null);
  const lastFocusCheckRef = useRef(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('gameledger_theme', theme);
    } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    const prevPath = prevPathRef.current;
    prevPathRef.current = location.pathname;
    if (location.pathname === '/logout') {
      queueMicrotask(() => {
        setLoggedIn(false);
        setCanAccessAdmin(false);
        setAuthChecked(true);
      });
      return;
    }
    let cancelled = false;
    api
      .me({ force: prevPath === '/logout' })
      .then((user) => {
        if (!cancelled) {
          setLoggedIn(Boolean(user?.role));
          setCanAccessAdmin(user?.role === 'admin' || user?.role === 'group_admin');
          lastFocusCheckRef.current = Date.now();
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoggedIn(false);
          setCanAccessAdmin(false);
          lastFocusCheckRef.current = Date.now();
        }
      })
      .finally(() => {
        if (!cancelled) setAuthChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [location.pathname]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (location.pathname === '/logout') return;
      if (Date.now() - lastFocusCheckRef.current < 5_000) return;
      lastFocusCheckRef.current = Date.now();
      api
        .me({ force: true })
        .then((user) => {
          setLoggedIn(Boolean(user?.role));
          setCanAccessAdmin(user?.role === 'admin' || user?.role === 'group_admin');
        })
        .catch(() => {
          setLoggedIn(false);
          setCanAccessAdmin(false);
        });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [location.pathname]);

  const loginUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/admin')}`;

  return (
    <div className="app">
      <header className="app-shell-nav">
        <Link to="/" className="app-shell-brand">
          <span className="brand-mark-sm"><BrandMarkIcon size={14} /></span>
          <span>PlayDumb</span>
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
