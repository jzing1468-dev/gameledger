import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, clearAuthState } from '../api';

export default function Logout() {
  const navigate = useNavigate();

  useEffect(() => {
    clearAuthState();
    api
      .logout()
      .catch(() => {})
      .finally(() => navigate('/', { replace: true }));
  }, [navigate]);

  return (
    <div className="loading">
      <div className="spinner" />
      <p>Signing out...</p>
    </div>
  );
}
