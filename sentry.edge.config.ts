import * as Sentry from "@sentry/nextjs";
import { scrubSentryEvent } from "@/lib/sentry-scrub";

Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  enabled: process.env.NODE_ENV === "production",
  sampleRate: 1.0,

  // The proxy runs here and sees every request URL, so it gets the same
  // scrubbing as the other runtimes. See src/lib/sentry-scrub.ts.
  beforeSend: scrubSentryEvent,
});
