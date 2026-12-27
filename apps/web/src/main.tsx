import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyTheme, getSavedThemeId } from './lib/themes';
import './index.css';
import App from './App';

applyTheme(getSavedThemeId());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
