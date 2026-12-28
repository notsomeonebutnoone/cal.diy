import type EventManager from "@calcom/features/bookings/lib/EventManager";
import type { BookingRepository } from "@calcom/features/bookings/repositories/BookingRepository";
import { BookingStatus } from "@calcom/prisma/enums";
import type { CalendarEvent } from "@calcom/types/Calendar";

/**
 * A confirmed booking that is moved to a time the host still has to approve stays in place
 * until the host accepts the new time. Otherwise a rejection would leave the attendee with no meeting.
 */
export function shouldKeepOriginalBookingUntilConfirmed({
  originalBooking,
  requiresConfirmation,
  isConfirmedByDefault,
  requiresPayment,
  isSeatedEvent,
  organizerUserId,
}: {
  originalBooking: { status: BookingStatus; userId: number | null } | null;
  requiresConfirmation: boolean;
  isConfirmedByDefault: boolean;
  requiresPayment: boolean;
  isSeatedEvent: boolean;
  organizerUserId: number;
}): boolean {
  if (!originalBooking || isConfirmedByDefault || isSeatedEvent) return false;
  // Only a host decision can reject the new time; a booking pending on payment alone has nothing to wait for.
  if (!requiresConfirmation || requiresPayment) return false;
  // The original's calendar events belong to its own host; releasing them later needs that host's credentials.
  if (originalBooking.userId !== organizerUserId) return false;
  return originalBooking.status === BookingStatus.ACCEPTED;
}

/**
 * When the host accepts a new time for a booking that was already confirmed, the original booking
 * was kept in place while the request was pending. Cancel it now and remove its calendar events and meetings,
 * so the accepted booking replaces it. Returns whether an original booking was released.
 */
export async function releaseOriginalBookingKeptUntilConfirmed({
  bookingRepository,
  eventManager,
  evt,
  originalBookingUid,
}: {
  bookingRepository: Pick<
    BookingRepository,
    "cancelAcceptedBookingReplacedByReschedule" | "findManyIncludeReferences"
  >;
  eventManager: Pick<EventManager, "deleteEventsAndMeetings">;
  evt: CalendarEvent;
  originalBookingUid: string;
}): Promise<boolean> {
  // Only an original that is still accepted was kept; one cancelled at reschedule time needs nothing more.
  const { count } = await bookingRepository.cancelAcceptedBookingReplacedByReschedule({
    uid: originalBookingUid,
  });
  if (count === 0) return false;

  const [originalBooking] = await bookingRepository.findManyIncludeReferences({
    where: { uid: originalBookingUid },
  });
  if (originalBooking?.references.length) {
    await eventManager.deleteEventsAndMeetings({
      event: {
        ...evt,
        uid: originalBooking.uid,
        startTime: originalBooking.startTime.toISOString(),
        endTime: originalBooking.endTime.toISOString(),
      },
      bookingReferences: originalBooking.references,
    });
  }
  return true;
}
