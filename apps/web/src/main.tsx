import { createWebPlatform } from '@dvizh/platform-web';
import { mountApp } from '@dvizh/ui';
import './style.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Missing #root element');
}
mountApp(container, { platform: createWebPlatform() });
