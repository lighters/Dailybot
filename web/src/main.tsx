import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import DevicePairing from './DevicePairing';
import { applyTheme, readTheme } from './theme';
import './styles.css';
applyTheme(readTheme());
createRoot(document.getElementById('root')!).render(<React.StrictMode><DevicePairing><App /></DevicePairing></React.StrictMode>);
