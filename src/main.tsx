import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { MobileBottomNav } from './components/MobileBottomNav';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <MobileBottomNav />
  </StrictMode>
);
