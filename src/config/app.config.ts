import { parseAllowedOrigins } from './allowed-origins.config.js';
import { registerAs } from '@nestjs/config';

export default registerAs('app', () => ({
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number.parseInt(process.env.PORT ?? '3000', 10),
  trustProxy: process.env.TRUST_PROXY === 'true',
  allowedOrigins: parseAllowedOrigins(
    process.env.ALLOWED_ORIGINS,
    process.env.NODE_ENV === 'production',
  ),
}));
