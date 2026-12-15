import React from 'react';
import { createRoot } from 'react-dom/client';
import Catalogue from './Catalogue.jsx';
import SignIn from './SignIn.jsx';

const rootElement = document.getElementById('root');
let signInRoot;
const viewRoots = new Map();

window.ReactPortal = {
  signIn(props) {
    if (!signInRoot) signInRoot = createRoot(rootElement);
    signInRoot.render(<SignIn {...props} />);
  },
  catalogue(element, props) {
    let root = viewRoots.get(element);
    if (!root) {
      root = createRoot(element);
      viewRoots.set(element, root);
    }
    root.render(<Catalogue {...props} />);
  },
  unmount() {
    if (signInRoot) {
      signInRoot.unmount();
      signInRoot = null;
    }
    for (const root of viewRoots.values()) root.unmount();
    viewRoots.clear();
  },
};

import(/* @vite-ignore */ '/js/app.js?v=21').catch((error) => {
  console.error('Could not load the existing portal workflows:', error);
  if (!signInRoot) signInRoot = createRoot(rootElement);
  signInRoot.render(<p className="error" role="alert">The library portal could not be loaded. Refresh the page or contact the librarian.</p>);
});
