import { useEffect, useState } from "react";
import apiRequest from "../../api/client";

const GENDER_LABELS = {
  MALE: "Male",
  FEMALE: "Female",
  OTHER: "Other",
};

const MEAL_TYPE_LABELS = {
  REGULAR: "Regular",
  VEGETARIAN: "Vegetarian",
  HALAL: "Halal",
  OTHER: "Other",
};

function formatDate(value) {
  if (!value) return "-";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return String(value);

  return date.toISOString().slice(0, 10);
}

function formatTimestamp(value, timezone) {
  if (!value) return "-";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return String(value);

  const timezoneLabel = {
    "Asia/Jakarta": "WIB",
    "Asia/Makassar": "WITA",
    "Asia/Jayapura": "WIT",
  }[timezone] || "WIB";
  return `${new Intl.DateTimeFormat("en-GB", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hour12: false, timeZone: timezone || "Asia/Jakarta",
  }).format(date)} ${timezoneLabel}`;
}

function formatStatus(status) {
  if (!status) return "-";

  return status
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function DetailItem({ label, value, isStatus }) {
  return (
    <div className="detail-grid__item">
      <p className="detail-grid__label">{label}</p>

      {isStatus ? (
        <span className={`booking-status booking-status--${value?.toLowerCase()}`}>
          {formatStatus(value)}
        </span>
      ) : (
        <p className="detail-grid__value">{value || "-"}</p>
      )}
    </div>
  );
}

export default function BookingDetailsModal({
  bookingId,
  onClose,
  title = "Booking Details",
  confirmLabel,
  onConfirm,
  isSubmitting = false,
  actionError = "",
}) {
  const isConfirmMode = Boolean(confirmLabel && onConfirm);
  const [booking, setBooking] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let isActive = true;

    const timer = window.setTimeout(async () => {
      setIsLoading(true);
      setError("");
      setBooking(null);

      try {
        const response = await apiRequest(`/api/booking/${bookingId}`);

        if (isActive) setBooking(response?.data ?? null);
      } catch (err) {
        if (isActive) setError(err.message || "Failed to load booking.");
      } finally {
        if (isActive) setIsLoading(false);
      }
    }, 0);

    return () => {
      isActive = false;
      window.clearTimeout(timer);
    };
  }, [bookingId]);

  const bookingFields = booking
    ? [
        { label: "Booking ID", value: booking.bookingNumber },
        {
          label: "Status",
          value: booking.status,
          isStatus: true,
        },
        { label: "Room", value: booking.bed?.room?.name },
        { label: "Bed", value: booking.bed?.name },
        {
          label: "Location",
          value: booking.bed?.room?.floor?.location?.name,
        },
        { label: "Floor", value: booking.bed?.room?.floor?.name },
        { label: "Booking Start Date", value: formatDate(booking.startedAt) },
        { label: "Booking End Date", value: formatDate(booking.endedAt) },
        { label: "Created At", value: formatDate(booking.createdAt) },
        { label: "Checked In At", value: formatTimestamp(booking.checkedInAt, booking.bed?.room?.floor?.location?.site?.timezone) },
        { label: "Checked Out At", value: formatTimestamp(booking.checkedOutAt, booking.bed?.room?.floor?.location?.site?.timezone) },
        { label: "Cancelled At", value: formatDate(booking.cancelledAt) },
        {
          label: "Cancellation Reason",
          value: booking.cancellationReason,
        },
        { label: "Site", value: booking.bed?.room?.floor?.location?.site?.name },
        { label: "Notes", value: booking.notes },
      ]
    : [];

  const residentFields = booking
    ? [
        { label: "Full Name", value: booking.resident?.fullName },
        { label: "Email", value: booking.resident?.email },
        { label: "Phone", value: booking.resident?.phone },
        {
          label: "Gender",
          value:
            GENDER_LABELS[booking.resident?.gender] ??
            booking.resident?.gender,
        },
        { label: "Nationality", value: booking.resident?.nationality },
        {
          label: "Meal Type",
          value:
            MEAL_TYPE_LABELS[booking.resident?.mealType] ??
            booking.resident?.mealType,
        },
        { label: "Company", value: booking.resident?.company },
        { label: "Department", value: booking.resident?.department },
        { label: "Title", value: booking.resident?.title },
        { label: "Site", value: booking.resident?.site?.name },
        { label: "Status", value: booking.resident?.status },
        {
          label: "Registered At",
          value: formatDate(booking.resident?.createdAt),
        },
      ]
    : [];

  return (
    <div
      className="modal-overlay"
      onMouseDown={() => !isSubmitting && onClose()}
    >
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label="Booking Details"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal__header">
          <h2 className="modal__title">{title}</h2>

          <button
            type="button"
            className="modal__close"
            onClick={onClose}
            aria-label="Close"
            disabled={isSubmitting}
          >
            <i className="bi bi-x-lg" aria-hidden="true" />
          </button>
        </div>

        <div className="modal__form">
          {isLoading && <p className="muted">Loading booking details...</p>}

          {!isLoading && error && <p className="error-text">{error}</p>}

          {!isLoading && !error && booking && (
            <>
              <section className="modal__section">
                <h3 className="modal__section-title">Booking</h3>

                <div className="detail-grid">
                  {bookingFields.map((field) => (
                    <DetailItem
                      key={field.label}
                      label={field.label}
                      value={field.value}
                      isStatus={field.isStatus}
                    />
                  ))}
                </div>
              </section>

              <section className="modal__section">
                <h3 className="modal__section-title">Resident</h3>

                <div className="detail-grid">
                  {residentFields.map((field) => (
                    <DetailItem
                      key={field.label}
                      label={field.label}
                      value={field.value}
                    />
                  ))}
                </div>
              </section>
            </>
          )}

          <div className="modal__actions">
            <button
              type="button"
              className="btn btn-neutral"
              onClick={onClose}
              disabled={isSubmitting}
            >
              {isConfirmMode ? "Cancel" : "Close"}
            </button>

            {isConfirmMode && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={onConfirm}
                disabled={isSubmitting || !booking}
                aria-busy={isSubmitting}
              >
                {isSubmitting ? (
                  <>
                    <i
                      className="bi bi-arrow-repeat app-spinner"
                      aria-hidden="true"
                    />
                    Processing...
                  </>
                ) : (
                  confirmLabel
                )}
              </button>
            )}
          </div>

          {actionError && (
            <p className="error-text" role="alert">
              {actionError}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
