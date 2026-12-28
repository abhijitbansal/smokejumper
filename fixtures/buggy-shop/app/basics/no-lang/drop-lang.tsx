'use client';

import { useEffect } from 'react';

/** Takes away the language and the icon that the layout gives every page. */
export function DropLang() {
  useEffect(() => {
    document.documentElement.removeAttribute('lang');
    document.querySelectorAll('link[rel~="icon"]').forEach((icon) => icon.remove());
  }, []);
  return null;
}
