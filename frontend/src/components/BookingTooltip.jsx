import { forwardRef } from "react";

const MS_PER_DAY = 1000 * 60 * 60 * 24;

const STATUS_LABELS = {
  in_house: "In house",
  overdue: "Overdue",
  confirmed: "Confirmed",
  in_request: "In request",
  checked_out: "Checked out",
  no_show: "No show",
  archived: "Archived",
  home_leave: "Home leave",
  cancelled: "Cancelled",
  allocated: "Allocated",
  unknown: "Unknown",
};

function normalizeStatus(status) {
  const key = String(status || "")
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  return key in STATUS_LABELS ? key : "unknown";
}

function statusLabel(status) {
  return STATUS_LABELS[normalizeStatus(status)];
}

function parseDate(dateStr) {
  if (!dateStr) return null;

  const [year, month, day] = dateStr.split("-").map(Number);

  return new Date(Date.UTC(year, month - 1, day));
}

function dayCount(start, end) {
  const startDate = start instanceof Date ? start : parseDate(start);
  const endDate = end instanceof Date ? end : parseDate(end);

  if (!startDate || !endDate) {
    return 0;
  }

  return Math.round((endDate - startDate) / MS_PER_DAY);
}

function daysUntil(dateString) {
  const target = parseDate(dateString);
  if (!target) return null;
  const now = new Date();
  const current = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
  );
  return Math.ceil((target.getTime() - current.getTime()) / MS_PER_DAY);
}

function countdownLabel(label, dateString) {
  const days = daysUntil(dateString);
  if (days === null) return null;
  return `${label}: ${days} ${days === 1 ? "day" : "days"}`;
}

const BookingTooltip = forwardRef(function BookingTooltip(
  { booking, position },
  ref,
) {
  if (!booking) {
    return null;
  }

  const statusClass = normalizeStatus(booking?.status);
  const countdown =
    statusClass === "confirmed"
      ? countdownLabel("Arriving in", booking?.started_at)
      : statusClass === "in_house"
        ? countdownLabel("Leaving in", booking?.ended_at)
        : null;
  const overdueDays = Number(booking?.overdueDays ?? 0);

  /*
   * The node mounts before it is measured, so it
   * stays hidden until a position is resolved.
   */
  const style = {
    left: position ? `${position.left}px` : "0px",
    top: position ? `${position.top}px` : "0px",
    "--tooltip-arrow-left": position ? `${position.arrowLeft}px` : "50%",
  };

  return (
    <div
      ref={ref}
      className={`booking-tooltip booking-tooltip--${
        position?.placement || "top"
      }${position ? " is-ready" : ""}`}
      style={style}
      role="tooltip"
    >
      <div className="booking-tooltip__header">
        <strong>{booking?.guest?.name || "Guest"}</strong>

        <span className={`tooltip-status tooltip-status--${statusClass}`}>
          {statusLabel(booking?.status)}
        </span>
      </div>

      <div className="booking-tooltip__divider" />
      {statusClass === "home_leave" ? (
        <>
         <div className="booking-tooltip__row">
            <span>Country</span>
            <strong>{booking?.guest?.country}</strong>
          </div>
          <div className="booking-tooltip__row">
            <span>Company</span>
            <strong>{booking?.guest?.company || "-"}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Department</span>
            <strong>{booking?.guest?.dept || "-"}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Meal</span>
            <strong>{booking?.guest?.meal_type}</strong>
          </div>
          <div className="booking-tooltip__row">
            <span>CHECK IN</span>
            <strong>{booking?.started_at || "-"}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>CHECK OUT (Leaved at)</span>
            <strong>{booking?.home_leave_started_at || "-"}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Booking ID</span>
            <strong>{booking?.bookingNumber}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Room</span>
            <strong>
              {booking?.room} / {booking?.bed?.name}
            </strong>
          </div>
        </>
      ) : (
        <>
          {countdown && (
            <div className="booking-tooltip__row">
              <span>{countdown.slice(0, countdown.indexOf(":"))}</span>
              <strong>{countdown.slice(countdown.indexOf(":") + 2)}</strong>
            </div>
          )}
          {overdueDays > 0 && (
            <div className="booking-tooltip__row">
              <span>Overdue date</span>
              <strong>{overdueDays} {overdueDays === 1 ? "day" : "days"}</strong>
            </div>
          )}
          <div className="booking-tooltip__row">
            <span>Booking ID</span>
            <strong>{booking?.bookingNumber} </strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Room</span>
            <strong>
              {booking?.room} / {booking?.bed?.name}
            </strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Gender</span>
            <strong>{booking?.guest?.gender}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Country</span>
            <strong>{booking?.guest?.country}</strong>
          </div>
          <div className="booking-tooltip__row">
            <span>Company</span>
            <strong>{booking?.guest?.company || "-"}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Department</span>
            <strong>{booking?.guest?.dept || "-"}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Meal</span>
            <strong>{booking?.guest?.meal_type}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Booked At</span>
            <strong>{booking?.booked_at}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Start</span>
            <strong>{booking?.started_at}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>End</span>
            <strong>{booking?.display_ended_at || booking?.ended_at}</strong>
          </div>

          <div className="booking-tooltip__row">
            <span>Duration</span>
            <strong>{dayCount(booking?.started_at, booking?.planned_ended_at || booking?.ended_at)} days</strong>
          </div>

          {booking?.notes && (
            <>
              <div className="booking-tooltip__divider" />

              <div className="booking-tooltip__notes">
                <span>Notes</span>

                <p>{booking.notes}</p>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
});

export default BookingTooltip;
