import { register as registerPane } from './cx.mjs';
import { register as registerGuard } from './guard.mjs';

export function register(on, options) {
  registerPane(on, options);
  registerGuard(on, options);
}
