import * as Sentry from "@sentry/nextjs";
import { scrubSentryEvent } from "@/lib/sentry-scrub";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

  // Only send errors in production
  enabled: process.env.NODE_ENV === "production",

  sampleRate: 1.0,

  // Server-side PII scrub — server errors often wrap raw Supabase row data or
  // request payloads, and request URLs can contain invite codes. See
  // src/lib/sentry-scrub.ts.
  beforeSend: scrubSentryEvent,
});
