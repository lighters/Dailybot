import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import DevicePairing from './DevicePairing';
import './styles.css';
createRoot(document.getElementById('root')!).render(<React.StrictMode><DevicePairing><App /></DevicePairing></React.StrictMode>);
