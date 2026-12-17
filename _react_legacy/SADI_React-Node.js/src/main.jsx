import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { applyCleanSlateStorageResetIfNeeded } from '@/lib/sadiCore';

// Protección global contra mutaciones DOM externas (traductor del navegador / extensiones)
// que causaban NotFoundError: Failed to execute 'removeChild' / 'insertBefore' on 'Node'.
if (typeof Node === 'function' && Node.prototype) {
  const originalRemoveChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function patchedRemoveChild(child) {
    if (child && child.parentNode !== this) {
      if (child.parentNode && child.parentNode.contains(child)) {
        try {
          return originalRemoveChild.call(child.parentNode, child);
        } catch {
          return child;
        }
      }
      return child;
    }
    return originalRemoveChild.apply(this, arguments);
  };

  const originalInsertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function patchedInsertBefore(newNode, referenceNode) {
    if (referenceNode && referenceNode.parentNode !== this) {
      return this.appendChild(newNode);
    }
    return originalInsertBefore.apply(this, arguments);
  };
}

applyCleanSlateStorageResetIfNeeded();

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
);