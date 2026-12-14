export function isStatusHost(hostHeader: string | undefined): boolean {
  const host = hostHeader?.trim().toLowerCase().replace(/:\d+$/, '');
  return Boolean(host?.startsWith('status.'));
}
