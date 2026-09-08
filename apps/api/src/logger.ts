// Structured logger for SweepPro API.
// In development, outputs pretty-printed logs to console.
// In production, emits JSON lines for log aggregators (Datadog, Loki, CloudWatch).

import pino from 'pino';

const isDev = process.env.NODE_ENV !== 'production';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (isDev ? 'debug' : 'info'),
  ...(isDev ? {
    transport: {
      target: 'pino-pretty',
      options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
    },
  } : {}),
  base: { service: 'sweeppro-api', version: '1.0.0' },
  serializers: {
    req: (req) => ({ method: req.method, url: req.url, ip: req.ip }),
    err: pino.stdSerializers.err,
  },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'body.password',
      'body.currentPassword',
      'body.newPassword',
      'body.token',
    ],
    censor: '[REDACTED]',
  },
});

export type Logger = typeof logger;
