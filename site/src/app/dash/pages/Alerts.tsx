// /app/alerts and /app/overlays: the libraries, sharing one page.
import { Library } from '../overlays/Library';

export const Alerts = () => <Library alerts />;
export const Overlays = () => <Library alerts={false} />;
