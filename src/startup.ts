function redactConnectionUrls(text: string): string {
  for (const value of [process.env.DATABASE_URL, process.env.REDIS_URL]) {
    if (value) text = text.replaceAll(value, '[redacted connection URL]');
  }

  return text.replace(/\b(?:postgres(?:ql)?|rediss?):\/\/[^\s"'<>]+/gi, '[redacted connection URL]');
}

export async function runStartup(bootstrap: () => Promise<void>): Promise<void> {
  try {
    await bootstrap();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;

    console.error('[Bootstrap] Startup failed', {
      message: redactConnectionUrls(message),
      stack: stack ? redactConnectionUrls(stack) : undefined,
      environment: {
        PORT: process.env.PORT === undefined ? 'undefined' : 'set',
        NODE_ENV: process.env.NODE_ENV === undefined ? 'undefined' : 'set',
        DATABASE_URL: process.env.DATABASE_URL === undefined ? 'undefined' : 'set',
        REDIS_URL: process.env.REDIS_URL === undefined ? 'undefined' : 'set',
        ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS === undefined ? 'undefined' : 'set',
      },
    });

    process.exit(1);
  }
}
