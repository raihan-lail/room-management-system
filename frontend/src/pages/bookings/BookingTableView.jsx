import { useCallback, useEffect, useMemo, useState } from "react";
import MainLayout from "../../components/MainLayout";
import TableRowActions from "../../components/TableRowActions";
import BookingCreateModal from "../../components/modals/BookingCreateModal";
import BookingDetailsModal from "../../components/modals/BookingDetailsModal";
import BookingEditModal from "../../components/modals/BookingEditModal";
import ExportModal from "../../components/modals/ExportModal";
import BookingImportModal from "../../components/modals/BookingImportModal";
import ConfirmModal from "../../components/modals/ConfirmModal";
import FlexibleButton from "../../components/FlexibleButtons";
import PageSizeSelect from "../../components/PageSizeSelect";
import apiRequest from "../../api/client";
import useAuth from "../../contexts/useAuth";
import { COUNTRIES } from "../../data/countries";

const PAGE_SIZE = 10;

const STATUS_OPTIONS = [
  "CONFIRMED",
  "IN_HOUSE",
  "OVERDUE",
  "HOME_LEAVE",
  "CHECKED_OUT",
  "CANCELLED",
  "ARCHIVED",
];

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

const APPROVAL_SUCCESS_MESSAGES = {
  cancel: "Booking cancellation request is sent.",
  extend: "Booking extension request is sent.",
  archive: "Booking archive request is sent.",
};

function formatDate(value) {
  if (!value) return "-";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return String(value);

  return date.toISOString().slice(0, 10);
}

function bookingDuration(startedAt, endedAt) {
  const start = startedAt ? Date.parse(`${String(startedAt).slice(0, 10)}T00:00:00Z`) : NaN;
  const end = endedAt ? Date.parse(`${String(endedAt).slice(0, 10)}T00:00:00Z`) : NaN;

  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.round((end - start) / 86400000);
}

function formatDuration(startedAt, endedAt) {
  const duration = bookingDuration(startedAt, endedAt);
  return duration === null ? "-" : `${duration} days`;
}

function formatStatus(status) {
  if (!status) return "-";

  return status
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function displayedBookingStatus(booking) {
  const endedAt = String(booking?.endedAt ?? "").slice(0, 10);
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
  return booking?.status === "IN_HOUSE" && endedAt < today
    ? "OVERDUE"
    : booking?.status;
}

function getBookings(response) {
  return Array.isArray(response?.data) ? response.data : [];
}

function getPagination(response, currentPage, pageSize) {
  const pagination = response?.pagination ?? {};
  const total = Number(pagination.total ?? 0);

  return {
    page: Number(pagination.page ?? currentPage),
    limit: Number(pagination.limit ?? pageSize),
    total,
    totalPages: Math.max(
      1,
      Number(pagination.totalPages ?? Math.ceil(total / pageSize)),
    ),
  };
}

export default function BookingTableView() {
  const { hasPermission } = useAuth();
  const canDeleteBookings = hasPermission("bookings.delete");

  const [bookings, setBookings] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: PAGE_SIZE,
    total: 0,
    totalPages: 1,
  });

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [startedAtFrom, setStartedAtFrom] = useState("");
  const [startedAtTo, setStartedAtTo] = useState("");

  const [sortConfig, setSortConfig] = useState({
    key: null,
    direction: "asc",
  });

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [viewingBookingId, setViewingBookingId] = useState(null);
  const [editingBooking, setEditingBooking] = useState(null);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [extendingBooking, setExtendingBooking] = useState(null);
  const [extensionDate, setExtensionDate] = useState("");
  const [archivingBooking, setArchivingBooking] = useState(null);
  const [checkingOutBooking, setCheckingOutBooking] = useState(null);
  const [cancellingBooking, setCancellingBooking] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [deletingBooking, setDeletingBooking] = useState(null);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [selectedBookingIds, setSelectedBookingIds] = useState([]);
  const [isSelectingAll, setIsSelectingAll] = useState(false);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [isSavingAction, setIsSavingAction] = useState(false);

  const exportFilterFields = useMemo(() => [
    { name: "search", label: "Search", type: "search", placeholder: "Resident, room, bed, company..." },
    { name: "status", label: "Status", type: "checkboxes", options: STATUS_OPTIONS.map((status) => ({ value: status, label: formatStatus(status) })) },
    { name: "startedAtFrom", label: "Start From", type: "date" },
    { name: "startedAtTo", label: "Start To", type: "date" },
    { name: "checkedInAt", label: "Checked In At", type: "date" },
    { name: "checkedOutAt", label: "Checked Out At", type: "date" },
    { name: "bookedAtFrom", label: "Booked From", type: "date" },
    { name: "bookedAtTo", label: "Booked To", type: "date" },
    { name: "residentName", label: "Resident Name" },
    { name: "country", label: "Nationality", type: "select", placeholderOption: "All nationalities", searchable: true, searchPlaceholder: "Search country...", options: COUNTRIES.map((country) => ({ value: country, label: country })) },
    { name: "gender", label: "Gender", type: "select", placeholderOption: "All genders", options: Object.entries(GENDER_LABELS).map(([value, label]) => ({ value, label })) },
    { name: "company", label: "Company" },
    { name: "title", label: "Title" },
    { name: "department", label: "Department" },
    { name: "mealType", label: "Meal Type" },
    { name: "roomName", label: "Room" },
    { name: "bedName", label: "Bed" },
  ], []);

  const loadBookings = useCallback(async () => {
    setIsLoading(true);
    setError("");

    try {
      const params = new URLSearchParams({
        page: String(currentPage),
        limit: String(pageSize),
      });

      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);

      if (startedAtFrom) {
        params.set(
          "startedAtFrom",
          new Date(`${startedAtFrom}T00:00:00.000Z`).toISOString(),
        );
      }

      if (startedAtTo) {
        params.set(
          "startedAtTo",
          new Date(`${startedAtTo}T23:59:59.999Z`).toISOString(),
        );
      }

      if (sortConfig.key) {
        params.set("sortBy", sortConfig.key);
        params.set("sortOrder", sortConfig.direction);
      }

      const response = await apiRequest(`/api/booking?${params.toString()}`);
      const pageInfo = getPagination(response, currentPage, pageSize);

      setBookings(getBookings(response));
      setPagination(pageInfo);
      setSelectedBookingIds([]);

      // Protect against a stale page after filtering.
      if (pageInfo.totalPages > 0 && currentPage > pageInfo.totalPages) {
        setCurrentPage(pageInfo.totalPages);
      }
    } catch (err) {
      setError(err.message || "Failed to load bookings.");
      setBookings([]);
      setSelectedBookingIds([]);
    } finally {
      setIsLoading(false);
    }
  }, [
    currentPage,
    pageSize,
    search,
    statusFilter,
    startedAtFrom,
    startedAtTo,
    sortConfig.key,
    sortConfig.direction,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadBookings();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadBookings]);

  useEffect(() => {
    if (!actionSuccess) return undefined;

    const timer = window.setTimeout(() => setActionSuccess(""), 5000);

    return () => window.clearTimeout(timer);
  }, [actionSuccess]);

  const startRow =
    pagination.total === 0
      ? 0
      : (pagination.page - 1) * pagination.limit + 1;
  const endRow = Math.min(
    pagination.page * pagination.limit,
    pagination.total,
  );

  const tableColumnCount = canDeleteBookings ? 15 : 14;

  const selectedBookingIdSet = useMemo(
    () => new Set(selectedBookingIds),
    [selectedBookingIds],
  );
  const allBookingsSelected =
    pagination.total > 0 && selectedBookingIds.length === pagination.total;
  const someBookingsSelected = selectedBookingIds.length > 0 && !allBookingsSelected;

  const toggleBookingSelection = (id) => {
    setSelectedBookingIds((prev) =>
      prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id],
    );
  };

  const toggleAllBookings = async () => {
    if (allBookingsSelected) {
      setSelectedBookingIds([]);
      return;
    }

    setIsSelectingAll(true);
    setError("");

    try {
      const params = new URLSearchParams({ idsOnly: "true" });

      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);

      if (startedAtFrom) {
        params.set(
          "startedAtFrom",
          new Date(`${startedAtFrom}T00:00:00.000Z`).toISOString(),
        );
      }

      if (startedAtTo) {
        params.set(
          "startedAtTo",
          new Date(`${startedAtTo}T23:59:59.999Z`).toISOString(),
        );
      }

      const response = await apiRequest(`/api/booking?${params.toString()}`);

      setSelectedBookingIds(Array.isArray(response?.ids) ? response.ids : []);
    } catch (err) {
      setError(err.message || "Failed to select all bookings.");
    } finally {
      setIsSelectingAll(false);
    }
  };

  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction:
        prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));
    setCurrentPage(1);
  };

  const handleSearchChange = (value) => {
    setSearch(value);
    setCurrentPage(1);
  };

  const handleStatusFilterChange = (value) => {
    setStatusFilter(value);
    setCurrentPage(1);
  };

  const handleStartedAtFromChange = (value) => {
    setStartedAtFrom(value);
    setCurrentPage(1);
  };

  const handleStartedAtToChange = (value) => {
    setStartedAtTo(value);
    setCurrentPage(1);
  };

  const handleBookingChanged = useCallback(async () => {
    if (currentPage === 1) {
      await loadBookings();
      return;
    }

    setCurrentPage(1);
  }, [currentPage, loadBookings]);

  const handleChangeRequested = useCallback(async () => {
    setActionSuccess("Booking change request is sent.");
    await handleBookingChanged();
  }, [handleBookingChanged]);

  const performBookingAction = async (booking, action, body) => {
    setIsSavingAction(true);
    setActionError("");
    try {
      await apiRequest(`/api/booking/${booking.id}/${action}`, {
        method: "POST",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const successMessage = APPROVAL_SUCCESS_MESSAGES[action];
      if (successMessage) setActionSuccess(successMessage);
      await handleBookingChanged();
      setExtendingBooking(null);
      setArchivingBooking(null);
      return true;
    } catch (err) {
      setActionError(err.message || "Booking action failed.");
    } finally {
      setIsSavingAction(false);
    }
  };

  const deleteSingleBooking = async () => {
    if (!deletingBooking) return;

    setIsSavingAction(true);
    setActionError("");

    try {
      await apiRequest(`/api/booking/${deletingBooking.id}`, {
        method: "DELETE",
      });
      setActionSuccess(
        `Booking ${deletingBooking.bookingNumber || ""} deleted.`,
      );
      setDeletingBooking(null);
      await handleBookingChanged();
    } catch (err) {
      setActionError(err.message || "Failed to delete booking.");
    } finally {
      setIsSavingAction(false);
    }
  };

  const deleteSelectedBookings = async () => {
    if (!selectedBookingIds.length) return;

    const count = selectedBookingIds.length;
    setIsSavingAction(true);
    setActionError("");

    try {
      await apiRequest("/api/booking", {
        method: "DELETE",
        body: JSON.stringify({ ids: selectedBookingIds }),
      });
      setActionSuccess(`${count} bookings deleted.`);
      setIsBulkDeleteOpen(false);
      setSelectedBookingIds([]);
      await handleBookingChanged();
    } catch (err) {
      setActionError(err.message || "Failed to delete bookings.");
    } finally {
      setIsSavingAction(false);
    }
  };

  const submitCancellation = async (event) => {
    event.preventDefault();
    if (!cancellingBooking) return;

    const reason = cancelReason.trim();
    if (!reason) {
      setActionError("Enter a cancellation reason.");
      return;
    }

    const succeeded = await performBookingAction(cancellingBooking, "cancel", { reason });
    if (succeeded) {
      setCancellingBooking(null);
      setCancelReason("");
    }
  };

  const submitExtension = (event) => {
    event.preventDefault();
    if (!extendingBooking || !extensionDate || extensionDate <= formatDate(extendingBooking.endedAt)) {
      setActionError("Choose an end date later than the current end date.");
      return;
    }
    performBookingAction(extendingBooking, "extend", {
      endedAt: new Date(`${extensionDate}T00:00:00.000Z`).toISOString(),
    });
  };

  const getStatusBookingActions = (booking) => {
    if (booking.status === "CONFIRMED") {
      return [
        {
          label: "Edit",
          icon: "bi bi-pencil-square",
          onClick: () => setEditingBooking(booking),
        },
        {
          label: "Cancel",
          icon: "bi bi-x-circle",
          danger: true,
          onClick: () => {
            setActionError("");
            setCancelReason("");
            setCancellingBooking(booking);
          },
        },
      ];
    }

    if (booking.status === "IN_HOUSE") {
      return [
        {
          label: "Edit",
          icon: "bi bi-pencil-square",
          onClick: () => setEditingBooking(booking),
        },
        {
          label: "Extend Stay",
          icon: "bi bi-calendar-plus",
          onClick: () => {
            setActionError("");
            setExtensionDate("");
            setExtendingBooking(booking);
          },
        },
        {
          label: "Check Out",
          icon: "bi bi-box-arrow-right",
          onClick: () => {
            setActionError("");
            setCheckingOutBooking(booking);
          },
        },
      ];
    }

    if (["CHECKED_OUT", "CANCELLED"].includes(booking.status)) {
      return [
        {
          label: "Edit",
          icon: "bi bi-pencil-square",
          onClick: () => setEditingBooking(booking),
        },
        {
          label: "Archive",
          icon: "bi bi-archive",
          onClick: () => {
            setActionError("");
            setArchivingBooking(booking);
          },
        },
      ];
    }
    if (booking.status === "HOME_LEAVE" ) {
      return [
         {
          label: "Edit",
          icon: "bi bi-pencil-square",
          onClick: () => setEditingBooking(booking),
        },
      ]
    }

    return [];
  };

  const getBookingActions = (booking) => {
    const actions = getStatusBookingActions(booking);

    if (!canDeleteBookings) return actions;

    return [
      ...actions,
      {
        label: "Delete",
        icon: "bi bi-trash",
        danger: true,
        permission: "bookings.delete",
        onClick: () => {
          setActionError("");
          setDeletingBooking(booking);
        },
      },
    ];
  };

  return (
    <MainLayout>
      <div className="dashboard">
        {/* HEADER */}
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">Bookings (table view)</h1>

            <p className="dashboard-header__subtitle">
              View and manage room bookings
            </p>
          </div>
        </div>

        {/* TOOLBAR */}
        <div className="bookings-toolbar form-actions">
          <label className="history-search">
            <i className="bi bi-search" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search bookings"
              placeholder="Search by resident, room, bed, email..."
              value={search}
              onChange={(event) => handleSearchChange(event.target.value)}
            />
          </label>

          <div className="bookings-toolbar__actions">
            {selectedBookingIds.length > 0 && (
              <FlexibleButton
                permission="bookings.delete"
                className="btn btn-danger"
                onClick={() => setIsBulkDeleteOpen(true)}
              >
                <i className="bi bi-trash" aria-hidden="true" />
                Delete Selected ({selectedBookingIds.length})
              </FlexibleButton>
            )}

            <label className="calendar-date-filter">
              <span>Status</span>
              <select
                aria-label="Filter bookings by status"
                value={statusFilter}
                onChange={(event) =>
                  handleStatusFilterChange(event.target.value)
                }
              >
                <option value="">All</option>
                {STATUS_OPTIONS.map((status) => (
                  <option key={status} value={status}>
                    {formatStatus(status)}
                  </option>
                ))}
              </select>
            </label>

            <label className="calendar-date-filter">
              <span>Start From</span>
              <input
                type="date"
                aria-label="Filter bookings starting from"
                value={startedAtFrom}
                onChange={(event) =>
                  handleStartedAtFromChange(event.target.value)
                }
              />
            </label>

            <label className="calendar-date-filter">
              <span>Start To</span>
              <input
                type="date"
                aria-label="Filter bookings starting until"
                value={startedAtTo}
                onChange={(event) =>
                  handleStartedAtToChange(event.target.value)
                }
              />
            </label>

            <FlexibleButton
              permission="bookings.import"
              className="btn btn-neutral"
              onClick={() => setIsImportModalOpen(true)}
            >
              <i className="bi bi-upload" aria-hidden="true" />
              Import
            </FlexibleButton>
            <FlexibleButton
              permission="bookings.export"
              className="btn btn-neutral"
              onClick={() => setIsExportModalOpen(true)}
            >
              <i className="bi bi-file-earmark-excel" aria-hidden="true" />
              Export
            </FlexibleButton>
            <FlexibleButton
              permission="bookings.create"
              className="btn btn-primary"
              onClick={() => setIsAddModalOpen(true)}
            >
              <i className="bi bi-plus-lg" aria-hidden="true" />
              Create New Booking
            </FlexibleButton>
          </div>
        </div>

        {error && <p className="error-text">{error}</p>}

        {/* TABLE CARD */}
        <section className="table-card content">
          {actionSuccess && (
            <div className="frontdesk-overdue-alert" role="status">
              {actionSuccess}
            </div>
          )}
          {actionError && !extendingBooking && !cancellingBooking && (
            <div className="frontdesk-overdue-alert" role="alert">{actionError}</div>
          )}
          <div className="office-table-wrapper">
            <table className="office-table">
              <thead>
                <tr>
                  {canDeleteBookings && (
                    <th className="table-col-check">
                      <input
                        type="checkbox"
                        className="table-checkbox"
                        aria-label="Select all bookings"
                        checked={allBookingsSelected}
                        disabled={isLoading || pagination.total === 0 || isSelectingAll}
                        onChange={toggleAllBookings}
                        ref={(element) => {
                          if (element) {
                            element.indeterminate = someBookingsSelected;
                          }
                        }}
                      />
                    </th>
                  )}
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("booking_id")}
                    >
                      Booking ID
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("room")}
                    >
                      Room
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>Bed</th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("guest")}
                    >
                      Guest
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("gender")}
                    >
                      Gender
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("country")}
                    >
                      Country
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("company")}
                    >
                      Company
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("meal_type")}
                    >
                      Meal Type
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("booked_at")}
                    >
                      Created At
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("started_at")}
                    >
                      Booking Start Date
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("ended_at")}
                    >
                      Booking End Date
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("duration")}
                    >
                      Duration
                      <i className="bi bi-sort-numeric-down" aria-hidden="true" />
                    </button>
                  </th>
                  <th>
                    <button
                      type="button"
                      className="table-sort"
                      onClick={() => handleSort("status")}
                    >
                      Status
                      <i className="bi bi-sort-alpha-down" aria-hidden="true" />
                    </button>
                  </th>
                  
                  <th>Action</th>
                </tr>
              </thead>

              <tbody>
                {isLoading ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="muted">
                      Loading bookings...
                    </td>
                  </tr>
                ) : bookings.length === 0 ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="muted">
                      No bookings found.
                    </td>
                  </tr>
                ) : (
                  bookings.map((booking) => (
                    <tr key={booking.id}>
                      {canDeleteBookings && (
                        <td className="table-col-check">
                          <input
                            type="checkbox"
                            className="table-checkbox"
                            aria-label={`Select booking ${booking.bookingNumber || ""}`}
                            checked={selectedBookingIdSet.has(booking.id)}
                            onChange={() => toggleBookingSelection(booking.id)}
                          />
                        </td>
                      )}

                      <td>
                        <strong>{booking.bookingNumber || "-"}</strong>
                      </td>

                      <td>
                        <strong>{booking.bed?.room?.name || "-"}</strong>
                      </td>

                      <td>{booking.bed?.name || "-"}</td>

                      <td>{booking.resident?.fullName || "-"}</td>

                      <td>
                        {GENDER_LABELS[booking.resident?.gender] ??
                          booking.resident?.gender ??
                          "-"}
                      </td>

                      <td>{booking.resident?.nationality || "-"}</td>

                      <td>{booking.resident?.company || "-"}</td>

                      <td>
                        {MEAL_TYPE_LABELS[booking.resident?.mealType] ??
                          booking.resident?.mealType ??
                          "-"}
                      </td>

                      <td>{formatDate(booking.createdAt)}</td>

                      <td>{formatDate(booking.startedAt)}</td>

                      <td>{formatDate(booking.endedAt)}</td>

                      <td>{formatDuration(booking.startedAt, booking.endedAt)}</td>

                      <td>
                        <span
                          className={`booking-status booking-status--${displayedBookingStatus(booking)?.toLowerCase()}`}
                        >
                          {formatStatus(displayedBookingStatus(booking))}
                        </span>
                      </td>

                      

                      <td>
                        <TableRowActions
                          label="booking"
                          rowLabel={booking.resident?.fullName}
                          onView={() => setViewingBookingId(booking.id)}
                          actions={getBookingActions(booking)}
                          permission="bookings.create"
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          <div className="office-pagination">
            <span className="office-page-info">
              Showing {startRow}–{endRow} of {pagination.total} bookings
            </span>

            <div className="office-page-nav">
              <PageSizeSelect
                value={pageSize}
                onChange={(size) => {
                  setPageSize(size);
                  setCurrentPage(1);
                }}
              />

              <button
                type="button"
                className="btn btn-neutral"
                disabled={isLoading || pagination.page <= 1}
                onClick={() =>
                  setCurrentPage((prev) => Math.max(1, prev - 1))
                }
              >
                <i className="bi bi-chevron-left" aria-hidden="true" />
                Prev
              </button>

              <span className="office-page-info">
                Page {pagination.page} of {pagination.totalPages}
              </span>

              <button
                type="button"
                className="btn btn-neutral"
                disabled={isLoading || pagination.page >= pagination.totalPages}
                onClick={() =>
                  setCurrentPage((prev) =>
                    Math.min(pagination.totalPages, prev + 1),
                  )
                }
              >
                Next
                <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {isAddModalOpen && (
        <BookingCreateModal
          onClose={() => setIsAddModalOpen(false)}
          onCreated={handleBookingChanged}
        />
      )}

      {viewingBookingId && (
        <BookingDetailsModal
          bookingId={viewingBookingId}
          onClose={() => setViewingBookingId(null)}
        />
      )}

      {editingBooking && (
        <BookingEditModal
          booking={editingBooking}
          onClose={() => setEditingBooking(null)}
          onUpdated={handleChangeRequested}
        />
      )}

      {isExportModalOpen && (
        <ExportModal
          title="Export Bookings"
          endpoint="/api/booking/export"
          filename="bookings.xlsx"
          entityLabel="bookings"
          filterFields={exportFilterFields}
          initialFilters={{ search, status: statusFilter, startedAtFrom, startedAtTo }}
          onClose={() => setIsExportModalOpen(false)}
        />
      )}

      {isImportModalOpen && (
        <BookingImportModal
          onClose={() => setIsImportModalOpen(false)}
          onImported={handleBookingChanged}
        />
      )}

      {extendingBooking && (
        <div className="modal-overlay" onMouseDown={() => !isSavingAction && setExtendingBooking(null)}>
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="booking-table-extend-title"
            onSubmit={submitExtension}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal__header">
              <h2 className="modal__title" id="booking-table-extend-title">Extend Stay</h2>
              <button type="button" className="modal__close" onClick={() => setExtendingBooking(null)} aria-label="Close" disabled={isSavingAction}>
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </div>
            <p className="modal__message">Choose a new end date for {extendingBooking.resident?.fullName || "this booking"}.</p>
            <label className="frontdesk-date">
              <span>New end date</span>
              <input type="date" required min={formatDate(extendingBooking.endedAt)} value={extensionDate} onChange={(event) => setExtensionDate(event.target.value)} />
            </label>
            {actionError && <p role="alert">{actionError}</p>}
            <div className="modal__actions">
              <button type="button" className="btn btn-neutral" onClick={() => setExtendingBooking(null)} disabled={isSavingAction}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={isSavingAction}>{isSavingAction ? "Saving..." : "Extend Stay"}</button>
            </div>
          </form>
        </div>
      )}

      {archivingBooking && (
        <ConfirmModal
          title="Archive booking"
          message={`Archive the booking for ${archivingBooking.resident?.fullName || "this resident"}?`}
          confirmLabel="Archive"
          onClose={() => setArchivingBooking(null)}
          onConfirm={() => performBookingAction(archivingBooking, "archive")}
        />
      )}

      {deletingBooking && (
        <ConfirmModal
          title="Delete booking"
          message={`Permanently delete the booking for ${deletingBooking.resident?.fullName || "this resident"}? This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onClose={() => setDeletingBooking(null)}
          onConfirm={deleteSingleBooking}
        />
      )}

      {isBulkDeleteOpen && (
        <ConfirmModal
          title="Delete selected bookings"
          message={`Permanently delete ${selectedBookingIds.length} selected bookings? This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onClose={() => setIsBulkDeleteOpen(false)}
          onConfirm={deleteSelectedBookings}
        />
      )}

      {checkingOutBooking && (
        <ConfirmModal
          title="Check out booking"
          message={`Check out ${checkingOutBooking.resident?.fullName || "this resident"}?`}
          confirmLabel="Check Out"
          onClose={() => setCheckingOutBooking(null)}
          onConfirm={() => {
            performBookingAction(checkingOutBooking, "check-out");
            setCheckingOutBooking(null);
          }}
        />
      )}

      {cancellingBooking && (
        <div
          className="modal-overlay"
          onMouseDown={() => !isSavingAction && setCancellingBooking(null)}
        >
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancel-booking-title"
            onSubmit={submitCancellation}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal__header">
              <h2 className="modal__title" id="cancel-booking-title">Cancel booking</h2>
              <button
                type="button"
                className="modal__close"
                onClick={() => setCancellingBooking(null)}
                aria-label="Close"
                disabled={isSavingAction}
              >
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </div>
            <p className="modal__message">
              Cancel the booking for {cancellingBooking.resident?.fullName || "this resident"}? This cannot be undone.
            </p>
            <div className="form-stack">
              <label className="form-field">
                <span>Cancellation reason</span>
                <input
                  type="text"
                  required
                  placeholder="Reason for cancellation"
                  value={cancelReason}
                  onChange={(event) => {
                    setCancelReason(event.target.value);
                    setActionError("");
                  }}
                  disabled={isSavingAction}
                />
              </label>
            </div>
            {actionError && <p role="alert">{actionError}</p>}
            <div className="modal__actions">
              <button
                type="button"
                className="btn btn-neutral"
                onClick={() => setCancellingBooking(null)}
                disabled={isSavingAction}
              >
                Keep Booking
              </button>
              <button type="submit" className="btn btn-danger" disabled={isSavingAction}>
                {isSavingAction ? "Cancelling..." : "Cancel Booking"}
              </button>
            </div>
          </form>
        </div>
      )}
    </MainLayout>
  );
}
