import type { BookingRepository } from "@calcom/features/bookings/repositories/BookingRepository";
import { APP_NAME } from "@calcom/lib/constants";
import { describe, expect, it, vi } from "vitest";
import { getRecurrenceIdForOccurrence, getRecurringSeriesOccurrence } from "./getRecurringSeriesOccurrence";

const WEEKLY = { freq: 2, interval: 1 };
const DAILY = { freq: 3, interval: 1 };

type StoredBooking = { uid: string; startTime: Date; fromReschedule: string | null };

const buildBookingRepository = ({
  bookings,
  firstOccurrence,
}: {
  bookings: StoredBooking[];
  firstOccurrence: { uid: string; iCalUID: string | null; startTime: Date } | null;
}) => {
  const repository = {
    findStartTimeAndFromRescheduleByUid: vi.fn(async ({ uid }: { uid: string }) => {
      const booking = bookings.find((b) => b.uid === uid);
      return booking ? { startTime: booking.startTime, fromReschedule: booking.fromReschedule } : null;
    }),
    findFirstOriginalByRecurringEventId: vi.fn(async () => firstOccurrence),
  };
  return repository as unknown as BookingRepository & typeof repository;
};

describe("getRecurrenceIdForOccurrence", () => {
  it("returns the RRULE instance in UTC for an occurrence after a DST change", () => {
    // Europe/London, 13:00 local each Friday. The clocks go forward on 28 Mar 2027.
    const recurrenceId = getRecurrenceIdForOccurrence({
      recurringEvent: WEEKLY,
      seriesStart: new Date("2027-03-12T13:00:00Z"),
      occurrenceStart: new Date("2027-04-02T12:00:00Z"),
    });

    expect(recurrenceId?.toISOString()).toBe("2027-04-02T13:00:00.000Z");
  });

  it("returns the series start for the first occurrence", () => {
    const recurrenceId = getRecurrenceIdForOccurrence({
      recurringEvent: WEEKLY,
      seriesStart: new Date("2027-03-12T13:00:00Z"),
      occurrenceStart: new Date("2027-03-12T13:00:00Z"),
    });

    expect(recurrenceId?.toISOString()).toBe("2027-03-12T13:00:00.000Z");
  });

  it("picks the nearest instance for a daily series", () => {
    const recurrenceId = getRecurrenceIdForOccurrence({
      recurringEvent: DAILY,
      seriesStart: new Date("2027-03-26T09:00:00Z"),
      occurrenceStart: new Date("2027-03-29T08:00:00Z"),
    });

    expect(recurrenceId?.toISOString()).toBe("2027-03-29T09:00:00.000Z");
  });

  it("returns null when no instance of the series is near the occurrence", () => {
    const recurrenceId = getRecurrenceIdForOccurrence({
      recurringEvent: { freq: 2, interval: 2 },
      seriesStart: new Date("2027-03-12T13:00:00Z"),
      occurrenceStart: new Date("2027-03-19T13:00:00Z"),
    });

    expect(recurrenceId).toBeNull();
  });
});

describe("getRecurrenceIdForOccurrence edge cases", () => {
  const recurrenceIdFor = (
    recurringEvent: { freq: number; interval: number },
    seriesStart: string,
    occurrenceStart: string
  ) =>
    getRecurrenceIdForOccurrence({
      recurringEvent,
      seriesStart: new Date(seriesStart),
      occurrenceStart: new Date(occurrenceStart),
    })?.toISOString() ?? null;

  it("handles the autumn DST change in Europe/London", () => {
    // 13:00 BST is 12:00 UTC; after 31 Oct 2027, 13:00 GMT is 13:00 UTC.
    expect(recurrenceIdFor(WEEKLY, "2027-10-15T12:00:00Z", "2027-11-05T13:00:00Z")).toBe(
      "2027-11-05T12:00:00.000Z"
    );
  });

  it("handles the spring DST change in America/New_York", () => {
    // 10:00 EST is 15:00 UTC; after 14 Mar 2027, 10:00 EDT is 14:00 UTC.
    expect(recurrenceIdFor(WEEKLY, "2027-03-05T15:00:00Z", "2027-03-19T14:00:00Z")).toBe(
      "2027-03-19T15:00:00.000Z"
    );
  });

  it("handles a southern hemisphere DST change (Australia/Sydney)", () => {
    // 10:00 AEDT is 23:00 UTC the day before; after 4 Apr 2027, 10:00 AEST is 00:00 UTC.
    expect(recurrenceIdFor(WEEKLY, "2027-03-25T23:00:00Z", "2027-04-09T00:00:00Z")).toBe(
      "2027-04-08T23:00:00.000Z"
    );
  });

  it("handles a half-hour DST change (Australia/Lord_Howe)", () => {
    // 10:00 at UTC+11 is 23:00 UTC; after 4 Apr 2027, 10:00 at UTC+10:30 is 23:30 UTC.
    expect(recurrenceIdFor(WEEKLY, "2027-03-25T23:00:00Z", "2027-04-08T23:30:00Z")).toBe(
      "2027-04-08T23:00:00.000Z"
    );
  });

  it("handles a monthly series across DST", () => {
    expect(recurrenceIdFor({ freq: 1, interval: 1 }, "2027-01-15T09:00:00Z", "2027-04-15T08:00:00Z")).toBe(
      "2027-04-15T09:00:00.000Z"
    );
  });

  it("handles a yearly series", () => {
    expect(recurrenceIdFor({ freq: 0, interval: 1 }, "2027-06-01T09:00:00Z", "2029-06-01T09:00:00Z")).toBe(
      "2029-06-01T09:00:00.000Z"
    );
  });

  it("matches an occurrence of a series that repeats every two weeks", () => {
    expect(recurrenceIdFor({ freq: 2, interval: 2 }, "2027-03-12T13:00:00Z", "2027-03-26T13:00:00Z")).toBe(
      "2027-03-26T13:00:00.000Z"
    );
  });

  it("treats a missing interval as every period", () => {
    expect(recurrenceIdFor({ freq: 2, interval: 0 }, "2027-03-12T13:00:00Z", "2027-03-19T13:00:00Z")).toBe(
      "2027-03-19T13:00:00.000Z"
    );
  });

  it("matches the last occurrence of a long series", () => {
    expect(recurrenceIdFor(WEEKLY, "2027-01-08T13:00:00Z", "2027-03-26T13:00:00Z")).toBe(
      "2027-03-26T13:00:00.000Z"
    );
  });

  it("returns null for a time before the series starts", () => {
    expect(recurrenceIdFor(WEEKLY, "2027-03-12T13:00:00Z", "2027-03-05T13:00:00Z")).toBeNull();
  });

  it("returns null for a time more than half a day away from any occurrence", () => {
    expect(recurrenceIdFor(WEEKLY, "2027-03-12T13:00:00Z", "2027-03-21T13:00:00Z")).toBeNull();
  });
});

describe("getRecurringSeriesOccurrence", () => {
  const firstOccurrence = {
    uid: "first",
    iCalUID: "first@Cal.diy",
    startTime: new Date("2027-03-12T13:00:00Z"),
  };

  it("identifies a cancelled occurrence by the series UID and its RECURRENCE-ID", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "fourth", startTime: new Date("2027-04-02T12:00:00Z"), fromReschedule: null }],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "fourth",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toEqual({ iCalUID: "first@Cal.diy", recurrenceId: "2027-04-02T13:00:00.000Z" });
    expect(bookingRepository.findFirstOriginalByRecurringEventId).toHaveBeenCalledWith({
      recurringEventId: "series",
    });
  });

  it("uses the originally booked start when the occurrence was already rescheduled", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [
        { uid: "third", startTime: new Date("2027-03-26T13:00:00Z"), fromReschedule: null },
        { uid: "third-moved", startTime: new Date("2027-03-24T10:00:00Z"), fromReschedule: "third" },
        {
          uid: "third-moved-again",
          startTime: new Date("2027-03-25T15:00:00Z"),
          fromReschedule: "third-moved",
        },
      ],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "third-moved-again",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence?.recurrenceId).toBe("2027-03-26T13:00:00.000Z");
  });

  it("falls back to the first booking's uid when it has no iCalUID", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "second", startTime: new Date("2027-03-19T13:00:00Z"), fromReschedule: null }],
      firstOccurrence: { ...firstOccurrence, iCalUID: "" },
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "second",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence?.iCalUID).toBe(`first@${APP_NAME}`);
  });

  it("returns null for a booking that is not part of a recurring series", async () => {
    const bookingRepository = buildBookingRepository({ bookings: [], firstOccurrence });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "single",
      recurringEventId: null,
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
    expect(bookingRepository.findFirstOriginalByRecurringEventId).not.toHaveBeenCalled();
  });

  it("returns null when the series can't be found", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "fourth", startTime: new Date("2027-04-02T12:00:00Z"), fromReschedule: null }],
      firstOccurrence: null,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "fourth",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
  });

  it("returns null instead of throwing when a lookup fails", async () => {
    const bookingRepository = buildBookingRepository({ bookings: [], firstOccurrence });
    bookingRepository.findFirstOriginalByRecurringEventId.mockRejectedValueOnce(new Error("db down"));

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "fourth",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
  });

  it("uses the series start for the first occurrence itself", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "first", startTime: firstOccurrence.startTime, fromReschedule: null }],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "first",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toEqual({ iCalUID: "first@Cal.diy", recurrenceId: "2027-03-12T13:00:00.000Z" });
  });

  it("keeps an iCalUID that a calendar provider gave the series", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "second", startTime: new Date("2027-03-19T13:00:00Z"), fromReschedule: null }],
      firstOccurrence: { ...firstOccurrence, iCalUID: "abc123@google.com" },
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "second",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence?.iCalUID).toBe("abc123@google.com");
  });

  it("falls back to the first booking's uid when its iCalUID is null", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "second", startTime: new Date("2027-03-19T13:00:00Z"), fromReschedule: null }],
      firstOccurrence: { ...firstOccurrence, iCalUID: null },
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "second",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence?.iCalUID).toBe(`first@${APP_NAME}`);
  });

  it("returns null when the event type is no longer recurring", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "second", startTime: new Date("2027-03-19T13:00:00Z"), fromReschedule: null }],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "second",
      recurringEventId: "series",
      recurringEvent: null,
    });

    expect(occurrence).toBeNull();
  });

  it("returns null when the booking can't be found", async () => {
    const bookingRepository = buildBookingRepository({ bookings: [], firstOccurrence });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "missing",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
  });

  it("returns null when a reschedule points to a booking that no longer exists", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "moved", startTime: new Date("2027-03-20T10:00:00Z"), fromReschedule: "deleted" }],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "moved",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
  });

  it("stops and returns null when reschedules point to each other", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [
        { uid: "a", startTime: new Date("2027-03-19T13:00:00Z"), fromReschedule: "b" },
        { uid: "b", startTime: new Date("2027-03-20T13:00:00Z"), fromReschedule: "a" },
      ],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "a",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
    expect(bookingRepository.findStartTimeAndFromRescheduleByUid).toHaveBeenCalledTimes(50);
  });

  it("follows a long chain of reschedules back to the original time", async () => {
    const chain = Array.from({ length: 20 }, (_, i) => ({
      uid: `move-${i}`,
      startTime: new Date(`2027-03-2${i % 10}T10:00:00Z`),
      fromReschedule: i === 0 ? null : `move-${i - 1}`,
    }));
    chain[0].startTime = new Date("2027-03-19T13:00:00Z");
    const bookingRepository = buildBookingRepository({ bookings: chain, firstOccurrence });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "move-19",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence?.recurrenceId).toBe("2027-03-19T13:00:00.000Z");
  });

  it("returns null when the original time no longer matches any occurrence", async () => {
    const bookingRepository = buildBookingRepository({
      bookings: [{ uid: "odd", startTime: new Date("2027-03-22T13:00:00Z"), fromReschedule: null }],
      firstOccurrence,
    });

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "odd",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
  });

  it("returns null instead of throwing when following a reschedule fails", async () => {
    const bookingRepository = buildBookingRepository({ bookings: [], firstOccurrence });
    bookingRepository.findStartTimeAndFromRescheduleByUid.mockRejectedValueOnce(new Error("db down"));

    const occurrence = await getRecurringSeriesOccurrence({
      bookingRepository,
      bookingUid: "fourth",
      recurringEventId: "series",
      recurringEvent: WEEKLY,
    });

    expect(occurrence).toBeNull();
  });
});
