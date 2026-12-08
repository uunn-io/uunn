import * as Sentry from "@sentry/nextjs";
import { scrubSentryEvent } from "@/lib/sentry-scrub";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Only send errors in production
  enabled: process.env.NODE_ENV === "production",

  sampleRate: 1.0,

  // No session replay — privacy first
  integrations: [],

  // Aggressive PII scrubbing — uunn is a zero-knowledge app, error reports
  // must never contain decrypted content, payloads, or routing data that
  // could deanonymize users or unions. Also strips query strings and URL
  // fragments, which can carry invite codes and invite keys. See
  // src/lib/sentry-scrub.ts.
  beforeSend: scrubSentryEvent,
});
