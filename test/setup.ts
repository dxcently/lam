/**
 * Test setup: pin the process time zone before any module reads a Date, so
 * timed iCalendar values convert to the same local strings everywhere.
 */
process.env.TZ = "UTC";
