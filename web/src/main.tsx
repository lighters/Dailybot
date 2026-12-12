import '@ui-sdk/core/web.css';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import DevicePairing from './DevicePairing';
import { applyTheme, readTheme } from './theme';
import { isDesktopShell } from './shell';
import './styles.css';
// The chat uses some of these classes too (command cards, the hidden file input), so they load with the shell.
import './details.css';
import './app-mark.css';
import './app-source.css';
import './composer-sources.css';
import './welcome-work.css';
applyTheme(readTheme());
if (isDesktopShell(location.search)) document.documentElement.dataset.shell = 'desktop';
createRoot(document.getElementById('root')!).render(<React.StrictMode><DevicePairing><App /></DevicePairing></React.StrictMode>);
