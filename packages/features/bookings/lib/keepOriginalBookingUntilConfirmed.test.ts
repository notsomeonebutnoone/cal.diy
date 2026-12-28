import { BookingStatus } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";
import { describe, expect, it, vi } from "vitest";
import {
  releaseOriginalBookingKeptUntilConfirmed,
  shouldKeepOriginalBookingUntilConfirmed,
} from "./keepOriginalBookingUntilConfirmed";

const ORGANIZER_ID = 101;

const base = {
  originalBooking: { status: BookingStatus.ACCEPTED, userId: ORGANIZER_ID },
  requiresConfirmation: true,
  isConfirmedByDefault: false,
  requiresPayment: false,
  isSeatedEvent: false,
  organizerUserId: ORGANIZER_ID,
};

describe("shouldKeepOriginalBookingUntilConfirmed", () => {
  it("keeps a confirmed booking when the new time waits for the host", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed(base)).toBe(true);
  });

  it("does not keep anything for a fresh booking", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed({ ...base, originalBooking: null })).toBe(false);
  });

  it("does not keep the original when the new booking is accepted right away", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed({ ...base, isConfirmedByDefault: true })).toBe(false);
  });

  it("does not keep the original when the event type needs no host approval", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed({ ...base, requiresConfirmation: false })).toBe(false);
  });

  it("does not keep the original when the new booking still has to be paid", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed({ ...base, requiresPayment: true })).toBe(false);
  });

  it("does not keep the original for seated events", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed({ ...base, isSeatedEvent: true })).toBe(false);
  });

  it("does not keep the original when the new booking goes to another host", () => {
    expect(shouldKeepOriginalBookingUntilConfirmed({ ...base, organizerUserId: 202 })).toBe(false);
  });

  it("does not keep an original that has no host", () => {
    expect(
      shouldKeepOriginalBookingUntilConfirmed({
        ...base,
        originalBooking: { status: BookingStatus.ACCEPTED, userId: null },
      })
    ).toBe(false);
  });

  it.each([
    BookingStatus.PENDING,
    BookingStatus.CANCELLED,
    BookingStatus.REJECTED,
    BookingStatus.AWAITING_HOST,
  ])("does not keep an original that is %s", (status) => {
    expect(
      shouldKeepOriginalBookingUntilConfirmed({
        ...base,
        originalBooking: { status, userId: ORGANIZER_ID },
      })
    ).toBe(false);
  });
});

const ORIGINAL_UID = "original-booking-uid";

const evt = {
  uid: "new-booking-uid",
  title: "Intro call",
  startTime: "2027-03-12T14:00:00.000Z",
  endTime: "2027-03-12T14:30:00.000Z",
} as CalendarEvent;

const originalBooking = {
  id: 1,
  uid: ORIGINAL_UID,
  startTime: new Date("2027-03-12T13:00:00.000Z"),
  endTime: new Date("2027-03-12T13:30:00.000Z"),
  references: [
    { uid: "google-event-id", type: "google_calendar", externalCalendarId: "primary", credentialId: 1 },
    { uid: "daily-room", type: "daily_video", externalCalendarId: null, credentialId: 2 },
  ],
};

function setup({ cancelledCount, booking = originalBooking }: { cancelledCount: number; booking?: unknown }) {
  const bookingRepository = {
    cancelAcceptedBookingReplacedByReschedule: vi.fn().mockResolvedValue({ count: cancelledCount }),
    findManyIncludeReferences: vi.fn().mockResolvedValue(booking ? [booking] : []),
  };
  const eventManager = { deleteEventsAndMeetings: vi.fn().mockResolvedValue(undefined) };
  return { bookingRepository, eventManager };
}

describe("releaseOriginalBookingKeptUntilConfirmed", () => {
  it("cancels the kept original and removes its calendar events and meetings", async () => {
    const { bookingRepository, eventManager } = setup({ cancelledCount: 1 });

    const released = await releaseOriginalBookingKeptUntilConfirmed({
      bookingRepository,
      eventManager,
      evt,
      originalBookingUid: ORIGINAL_UID,
    });

    expect(released).toBe(true);
    expect(bookingRepository.cancelAcceptedBookingReplacedByReschedule).toHaveBeenCalledWith({
      uid: ORIGINAL_UID,
    });
    expect(eventManager.deleteEventsAndMeetings).toHaveBeenCalledTimes(1);
    expect(eventManager.deleteEventsAndMeetings).toHaveBeenCalledWith({
      event: expect.objectContaining({
        uid: ORIGINAL_UID,
        title: "Intro call",
        startTime: "2027-03-12T13:00:00.000Z",
        endTime: "2027-03-12T13:30:00.000Z",
      }),
      bookingReferences: originalBooking.references,
    });
  });

  it("cancels the original before touching its calendar events", async () => {
    const { bookingRepository, eventManager } = setup({ cancelledCount: 1 });

    await releaseOriginalBookingKeptUntilConfirmed({
      bookingRepository,
      eventManager,
      evt,
      originalBookingUid: ORIGINAL_UID,
    });

    const cancelOrder =
      bookingRepository.cancelAcceptedBookingReplacedByReschedule.mock.invocationCallOrder[0];
    const deleteOrder = eventManager.deleteEventsAndMeetings.mock.invocationCallOrder[0];
    expect(cancelOrder).toBeLessThan(deleteOrder);
  });

  it("does nothing more when the original was already cancelled at reschedule time", async () => {
    const { bookingRepository, eventManager } = setup({ cancelledCount: 0 });

    const released = await releaseOriginalBookingKeptUntilConfirmed({
      bookingRepository,
      eventManager,
      evt,
      originalBookingUid: ORIGINAL_UID,
    });

    expect(released).toBe(false);
    expect(bookingRepository.findManyIncludeReferences).not.toHaveBeenCalled();
    expect(eventManager.deleteEventsAndMeetings).not.toHaveBeenCalled();
  });

  it("does not delete anything when the original has no calendar events or meetings", async () => {
    const { bookingRepository, eventManager } = setup({
      cancelledCount: 1,
      booking: { ...originalBooking, references: [] },
    });

    const released = await releaseOriginalBookingKeptUntilConfirmed({
      bookingRepository,
      eventManager,
      evt,
      originalBookingUid: ORIGINAL_UID,
    });

    expect(released).toBe(true);
    expect(eventManager.deleteEventsAndMeetings).not.toHaveBeenCalled();
  });

  it("does not fail when the original can no longer be read after cancelling", async () => {
    const { bookingRepository, eventManager } = setup({ cancelledCount: 1, booking: null });

    await expect(
      releaseOriginalBookingKeptUntilConfirmed({
        bookingRepository,
        eventManager,
        evt,
        originalBookingUid: ORIGINAL_UID,
      })
    ).resolves.toBe(true);
    expect(eventManager.deleteEventsAndMeetings).not.toHaveBeenCalled();
  });

  it("leaves the accepted booking's own event untouched", async () => {
    const { bookingRepository, eventManager } = setup({ cancelledCount: 1 });

    await releaseOriginalBookingKeptUntilConfirmed({
      bookingRepository,
      eventManager,
      evt,
      originalBookingUid: ORIGINAL_UID,
    });

    expect(evt.uid).toBe("new-booking-uid");
    expect(evt.startTime).toBe("2027-03-12T14:00:00.000Z");
  });
});
