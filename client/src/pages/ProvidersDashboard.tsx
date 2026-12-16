import { AdminDashboard } from './AdminDashboard';

/** Legacy route wrapper — Providers Management is now integrated directly inside AdminDashboard. */
export function ProvidersDashboard() {
  return <AdminDashboard initialTab="providers" />;
}
