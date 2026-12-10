/** Accept exact HTTP(S) origins only; production permits HTTPS and explicit localhost:3000. */
export function parseAllowedOrigins(
  value: string | undefined,
  production = false,
): string[] {
  if (production && !value?.trim()) {
    throw new Error(
      'ALLOWED_ORIGINS must specify explicit origins in production',
    );
  }
  const origins = (value ?? 'http://localhost:3000')
    .split(',')
    .map((origin) => origin.trim());
  if (
    origins.some((origin) => {
      try {
        const url = new URL(origin);
        return (
          origin.includes('*') ||
          url.username !== '' ||
          url.password !== '' ||
          !['http:', 'https:'].includes(url.protocol) ||
          (production && url.protocol !== 'https:' && origin !== 'http://localhost:3000') ||
          origin !== url.origin
        );
      } catch {
        return true;
      }
    })
  ) {
    throw new Error(
      'ALLOWED_ORIGINS must contain exact HTTP(S) origins without credentials, paths, or wildcards',
    );
  }
  return [...new Set(origins)];
}
