import { mountChecker } from './app/app';
import './app/styles.css';

const root = document.getElementById('checker-app') ?? document.getElementById('app');
if (root) {
  mountChecker(root, {
    version: root.dataset.version || __CHECKER_VERSION__,
    commit: root.dataset.commit || __CHECKER_COMMIT__,
  });
}
