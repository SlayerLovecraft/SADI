import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { applyCleanSlateStorageResetIfNeeded } from '@/lib/sadiCore';

applyCleanSlateStorageResetIfNeeded();

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
);