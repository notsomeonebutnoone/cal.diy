import {
  BookingLocations,
  createBookingScenario,
  getBooker,
  getDate,
  getOrganizer,
  getScenarioData,
  mockSuccessfulVideoMeetingCreation,
  TestData,
} from "@calcom/testing/lib/bookingScenario/bookingScenario";
import { BookingStatus } from "@calcom/prisma/enums";
import { getMockRequestDataForBooking } from "@calcom/testing/lib/bookingScenario/getMockRequestDataForBooking";
import { setupAndTeardown } from "@calcom/testing/lib/bookingScenario/setupAndTeardown";
import type { Fixtures } from "@calcom/testing/lib/fixtures/fixtures";
import { test } from "@calcom/testing/lib/fixtures/fixtures";
import { describe, expect } from "vitest";
import { getNewBookingHandler } from "./handleNewBooking/test/getNewBookingHandler";

const booker = getBooker({ email: "booker@example.com", name: "Booker" });
const organizer = getOrganizer({
  name: "Organizer",
  email: "organizer@example.com",
  id: 101,
  schedules: [TestData.schedules.IstWorkHours],
});

const SERIES_ICAL_UID = "series-first@Cal.diy";
const LENGTH_MS = 15 * 60 * 1000;

const toIcsUtc = (isoDate: string) => `${isoDate.split(".")[0].replace(/[-:]/g, "")}Z`;
const startOn = (dateIncrement: number, time = "05:00") =>
  `${getDate({ dateIncrement }).dateString}T${time}:00.000Z`;
const endOf = (start: string) => new Date(new Date(start).getTime() + LENGTH_MS).toISOString();

const buildBooking = ({
  uid,
  startTime,
  iCalUID = `${uid}@Cal.diy`,
  recurringEventId = "weekly-series",
  status = BookingStatus.ACCEPTED,
  fromReschedule,
  attendees = [booker],
}: {
  uid: string;
  startTime: string;
  iCalUID?: string;
  recurringEventId?: string | null;
  status?: BookingStatus;
  fromReschedule?: string;
  attendees?: { email: string; name: string }[];
}) => ({
  uid,
  recurringEventId,
  iCalUID,
  iCalSequence: 0,
  fromReschedule,
  title: "Weekly sync",
  eventTypeId: 1,
  userId: 101,
  status,
  attendees: attendees.map(({ email, name }) => ({ email, name, timeZone: "Europe/London" })),
  responses: {
    email: booker.email,
    name: booker.name,
    location: { optionValue: "", value: BookingLocations.CalVideo },
  },
  startTime,
  endTime: endOf(startTime),
});

const weeklySeries = () => {
  const starts = [startOn(1), startOn(8), startOn(15)];
  const bookings = [
    buildBooking({ uid: "series-first", startTime: starts[0], iCalUID: SERIES_ICAL_UID }),
    buildBooking({ uid: "series-second", startTime: starts[1] }),
    buildBooking({ uid: "series-third", startTime: starts[2] }),
  ];
  return { starts, bookings };
};

const WEEKLY_THREE_TIMES = { freq: 2, count: 3, interval: 1 };

const createScenario = async (
  bookings: ReturnType<typeof buildBooking>[],
  recurringEvent: typeof WEEKLY_THREE_TIMES | null = WEEKLY_THREE_TIMES
) => {
  await createBookingScenario(
    getScenarioData({
      eventTypes: [
        {
          id: 1,
          slotInterval: 15,
          length: 15,
          recurringEvent,
          users: [{ id: 101 }],
        },
      ],
      bookings,
      organizer,
      apps: [TestData.apps["daily-video"]],
    })
  );
  mockSuccessfulVideoMeetingCreation({ metadataLookupKey: "dailyvideo" });
};

const cancel = async (
  uid: string,
  extra: { allRemainingBookings?: boolean; cancelSubsequentBookings?: boolean } = {}
) => {
  const handleCancelBooking = (await import("@calcom/features/bookings/lib/handleCancelBooking")).default;
  await handleCancelBooking({
    bookingData: { uid, cancelledBy: organizer.email, cancellationReason: "Can't make it", ...extra },
    userId: organizer.id,
  });
};

const rescheduleTo = async (rescheduleUid: string, start: string) => {
  await getNewBookingHandler()({
    bookingData: getMockRequestDataForBooking({
      data: {
        eventTypeId: 1,
        rescheduleUid,
        start,
        end: endOf(start),
        responses: {
          email: booker.email,
          name: booker.name,
          location: { optionValue: "", value: BookingLocations.CalVideo },
        },
        rescheduledBy: organizer.email,
      },
    }),
  });
};

const getIcsSentTo = (emails: Fixtures["emails"], to: string) => {
  const email = emails.get().find((sentEmail) => sentEmail.to.includes(to) && sentEmail.icalEvent);
  const content = email?.icalEvent?.content;
  if (!content) throw new Error(`No .ics was sent to ${to}`);
  return content;
};

const occurrenceOfSeries = (start: string) =>
  `UID:${SERIES_ICAL_UID}\r\nRECURRENCE-ID:${toIcsUtc(start)}\r\n`;

describe("Emails about one occurrence of a recurring series", () => {
  setupAndTeardown();

  describe("cancelling", () => {
    test("cancels that occurrence in attendee and organizer calendars", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      await createScenario(bookings);

      await cancel("series-second");

      for (const recipient of [booker.email, organizer.email]) {
        const ics = getIcsSentTo(emails, recipient);
        expect(ics).toContain(occurrenceOfSeries(starts[1]));
        expect(ics).toContain("METHOD:CANCEL");
        expect(ics).toContain("STATUS:CANCELLED");
        expect(ics).not.toContain("RRULE");
        expect(ics).not.toContain("UID:series-second");
      }
    });

    test("uses the originally booked time of an occurrence that was moved before", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      const movedStart = startOn(9, "10:00");
      bookings[1].status = BookingStatus.CANCELLED;
      await createScenario([
        ...bookings,
        buildBooking({ uid: "series-second-moved", startTime: movedStart, fromReschedule: "series-second" }),
      ]);

      await cancel("series-second-moved");

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain(occurrenceOfSeries(starts[1]));
      expect(ics).toContain(`DTSTART:${toIcsUtc(movedStart)}`);
    });

    test("keeps sending the whole series when all remaining occurrences are cancelled", async ({
      emails,
    }) => {
      const { bookings } = weeklySeries();
      await createScenario(bookings);

      await cancel("series-first", { allRemainingBookings: true });

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain(`UID:${SERIES_ICAL_UID}`);
      expect(ics).toContain("RRULE:");
      expect(ics).not.toContain("RECURRENCE-ID");
    });

    test("leaves a booking outside any series unchanged", async ({ emails }) => {
      await createScenario([buildBooking({ uid: "single", startTime: startOn(1), recurringEventId: null })]);

      await cancel("single");

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain("UID:single@Cal.diy");
      expect(ics).not.toContain("RECURRENCE-ID");
    });

    test("cancels the first occurrence of the series", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      await createScenario(bookings);

      await cancel("series-first");

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain(occurrenceOfSeries(starts[0]));
      expect(ics).not.toContain("RRULE");
    });

    test("cancels the last occurrence of the series", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      await createScenario(bookings);

      await cancel("series-third");

      expect(getIcsSentTo(emails, booker.email)).toContain(occurrenceOfSeries(starts[2]));
    });

    test("sends every attendee a file that cancels the occurrence", async ({ emails }) => {
      const guest = { email: "guest@example.com", name: "Guest" };
      const starts = [startOn(1), startOn(8)];
      await createScenario([
        buildBooking({ uid: "series-first", startTime: starts[0], iCalUID: SERIES_ICAL_UID }),
        buildBooking({ uid: "series-second", startTime: starts[1], attendees: [booker, guest] }),
      ]);

      await cancel("series-second");

      for (const recipient of [booker.email, guest.email, organizer.email]) {
        expect(getIcsSentTo(emails, recipient)).toContain(occurrenceOfSeries(starts[1]));
      }
    });

    test("follows an occurrence that was moved twice back to its booked time", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      bookings[1].status = BookingStatus.CANCELLED;
      await createScenario([
        ...bookings,
        buildBooking({
          uid: "series-second-moved",
          startTime: startOn(9, "10:00"),
          status: BookingStatus.CANCELLED,
          fromReschedule: "series-second",
        }),
        buildBooking({
          uid: "series-second-moved-again",
          startTime: startOn(10, "11:00"),
          fromReschedule: "series-second-moved",
        }),
      ]);

      await cancel("series-second-moved-again");

      expect(getIcsSentTo(emails, booker.email)).toContain(occurrenceOfSeries(starts[1]));
    });

    test("finds the occurrence after a DST change in the series", async ({ emails }) => {
      // Europe/London at 13:00: UTC 13:00 until 28 Mar 2027, then 12:00.
      const seriesStarts = ["2027-03-12", "2027-03-19", "2027-03-26"].map((d) => `${d}T13:00:00.000Z`);
      const afterDst = "2027-04-02T12:00:00.000Z";
      await createScenario(
        [
          buildBooking({ uid: "series-first", startTime: seriesStarts[0], iCalUID: SERIES_ICAL_UID }),
          buildBooking({ uid: "series-second", startTime: seriesStarts[1] }),
          buildBooking({ uid: "series-third", startTime: seriesStarts[2] }),
          buildBooking({ uid: "series-fourth", startTime: afterDst }),
        ],
        { freq: 2, count: 4, interval: 1 }
      );

      await cancel("series-fourth");

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain(occurrenceOfSeries("2027-04-02T13:00:00.000Z"));
      expect(ics).toContain(`DTSTART:${toIcsUtc(afterDst)}`);
    });

    test("falls back to the first booking's uid when the series has no stored iCalUID", async ({
      emails,
    }) => {
      const { starts, bookings } = weeklySeries();
      bookings[0].iCalUID = "";
      await createScenario(bookings);

      await cancel("series-second");

      expect(getIcsSentTo(emails, booker.email)).toContain(
        `UID:series-first@Cal.diy\r\nRECURRENCE-ID:${toIcsUtc(starts[1])}\r\n`
      );
    });

    test("raises SEQUENCE so calendars apply the cancellation", async ({ emails }) => {
      const { bookings } = weeklySeries();
      await createScenario(bookings);

      await cancel("series-second");

      expect(getIcsSentTo(emails, booker.email)).toContain("SEQUENCE:1");
    });

    test("keeps the booking's own UID when the event type is no longer recurring", async ({ emails }) => {
      const { bookings } = weeklySeries();
      await createScenario(bookings, null);

      await cancel("series-second");

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain("UID:series-second@Cal.diy");
      expect(ics).not.toContain("RECURRENCE-ID");
    });

    test("leaves cancelling this and later occurrences as before", async ({ emails }) => {
      const { bookings } = weeklySeries();
      await createScenario(bookings);

      await cancel("series-second", { cancelSubsequentBookings: true });

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain("UID:series-second@Cal.diy");
      expect(ics).not.toContain("RECURRENCE-ID");
    });
  });

  describe("rescheduling", () => {
    test("moves that occurrence in attendee and organizer calendars", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      await createScenario(bookings);
      const newStart = startOn(9, "06:00");

      await rescheduleTo("series-second", newStart);

      for (const recipient of [booker.email, organizer.email]) {
        const ics = getIcsSentTo(emails, recipient);
        expect(ics).toContain(occurrenceOfSeries(starts[1]));
        expect(ics).toContain(`DTSTART:${toIcsUtc(newStart)}`);
        expect(ics).toContain("METHOD:REQUEST");
        expect(ics).not.toContain("RRULE");
      }
    });

    test("uses the series start as the RECURRENCE-ID when the first occurrence moves", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      await createScenario(bookings);
      const newStart = startOn(2, "06:00");

      await rescheduleTo("series-first", newStart);

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain(occurrenceOfSeries(starts[0]));
      expect(ics).toContain(`DTSTART:${toIcsUtc(newStart)}`);
    });

    test("moves the last occurrence of the series", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      await createScenario(bookings);

      await rescheduleTo("series-third", startOn(16, "06:00"));

      expect(getIcsSentTo(emails, booker.email)).toContain(occurrenceOfSeries(starts[2]));
    });

    test("moves an occurrence that was already moved, keeping its booked time", async ({ emails }) => {
      const { starts, bookings } = weeklySeries();
      bookings[1].status = BookingStatus.CANCELLED;
      await createScenario([
        ...bookings,
        buildBooking({
          uid: "series-second-moved",
          startTime: startOn(9, "06:00"),
          fromReschedule: "series-second",
        }),
      ]);
      const newStart = startOn(10, "07:00");

      await rescheduleTo("series-second-moved", newStart);

      const ics = getIcsSentTo(emails, booker.email);
      expect(ics).toContain(occurrenceOfSeries(starts[1]));
      expect(ics).toContain(`DTSTART:${toIcsUtc(newStart)}`);
    });

    test("raises SEQUENCE so calendars apply the new time", async ({ emails }) => {
      const { bookings } = weeklySeries();
      await createScenario(bookings);

      await rescheduleTo("series-second", startOn(9, "06:00"));

      expect(getIcsSentTo(emails, booker.email)).toContain("SEQUENCE:1");
    });

    test("leaves rescheduling a booking outside any series unchanged", async ({ emails }) => {
      await createScenario([buildBooking({ uid: "single", startTime: startOn(1), recurringEventId: null })]);

      await rescheduleTo("single", startOn(2, "06:00"));

      expect(getIcsSentTo(emails, booker.email)).not.toContain("RECURRENCE-ID");
    });
  });
});
