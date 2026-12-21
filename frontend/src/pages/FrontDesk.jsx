import { useCallback, useEffect, useMemo, useState } from "react";
import MainLayout from "../components/MainLayout";
import apiRequest from "../api/client";
import TableRowActions from "../components/TableRowActions";
import BookingModal from "../components/modals/BookingModal";
import BookingDetailsModal from "../components/modals/BookingDetailsModal";
import ConfirmModal from "../components/modals/ConfirmModal";
import ExportModal from "../components/modals/ExportModal";
import { addFormSchemas, buildRow } from "../components/modals/addFormSchemas";
import FlexibleButton from "../components/FlexibleButtons";
import PageSizeSelect from "../components/PageSizeSelect";
import useAuth from "../contexts/useAuth";
import { COUNTRIES } from "../data/countries";

const PAGE_SIZE = 10;
const BOOKING_TABS = [
  "arrival",
  "in-house",
  "home_leave",
  "near-end",
  "departure",
];
const ALERT_SEGMENTS = new Set(["arrival", "near-end", "departure"]);

const GENDER_LABELS = {
  MALE: "Male",
  FEMALE: "Female",
  OTHER: "Other",
};

const EXPORT_FILTER_FIELDS = [
  {
    name: "search",
    label: "Search",
    type: "search",
    placeholder: "Resident, room, bed, company...",
  },
  { name: "startedAtFrom", label: "Start From", type: "date" },
  { name: "startedAtTo", label: "Start To", type: "date" },
  { name: "checkedInAt", label: "Checked In At", type: "date" },
  { name: "checkedOutAt", label: "Checked Out At", type: "date" },
  { name: "bookedAtFrom", label: "Booked From", type: "date" },
  { name: "bookedAtTo", label: "Booked To", type: "date" },
  { name: "residentName", label: "Resident Name" },
  {
    name: "country",
    label: "Nationality",
    type: "select",
    placeholderOption: "All nationalities",
    searchable: true,
    searchPlaceholder: "Search country...",
    options: COUNTRIES.map((country) => ({ value: country, label: country })),
  },
  {
    name: "gender",
    label: "Gender",
    type: "select",
    placeholderOption: "All genders",
    options: Object.entries(GENDER_LABELS).map(([value, label]) => ({
      value,
      label,
    })),
  },
  { name: "company", label: "Company" },
  { name: "title", label: "Title" },
  { name: "department", label: "Department" },
  { name: "mealType", label: "Meal Type" },
  { name: "roomName", label: "Room" },
  { name: "bedName", label: "Bed" },
];

const SEGMENTS = [
  {
    id: "arrival",
    label: "Arrival",
    icon: "bi-box-arrow-in-down",
    title: "Arrival Schedule",
  },
  {
    id: "in-house",
    label: "In House",
    icon: "bi-house-door",
    title: "Current In House",
  },
  {
    id: "home_leave",
    label: "Home Leave",
    icon: "bi-door-open",
    title: "Current Home Leave",
  },
  {
    id: "near-end",
    label: "Near End Date",
    icon: "bi-door-open",
    title: "Ended Soon",
  },
  {
    id: "departure",
    label: "Departure",
    icon: "bi-box-arrow-right",
    title: "Departure Schedule",
  },
];

const ACTION_SUCCESS_MESSAGES = {
  "check-in": (name) => `Resident ${name} checked in successfully.`,
  "check-out": (name) => `Resident ${name} checked out successfully.`,
  "home-leaves": (name) => `Home leave recorded for ${name}.`,
  "return-from-leave": (name) => `${name} returned from home leave.`,
  "send-reminder": (name) => `Near-end reminder email sent to ${name}.`,
  cancel: (name) =>
    `Booking cancellation request for ${name} successfully sent. `,
  extend: (name) => `Booking extention request for ${name} successfully sent.`,
};

const selectedDateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const getTodayKey = () => {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");

  return `${now.getFullYear()}-${month}-${day}`;
};

const toApiTab = (tab) => (tab === "home_leave" ? "home-leave" : tab);

const formatFilenameDate = (value) => {
  const date = new Date(`${value}T00:00:00`);
  const month = new Intl.DateTimeFormat("en-US", { month: "long" })
    .format(date)
    .toLowerCase();

  return `${date.getDate()}-${month}-${date.getFullYear()}`;
};

const toHomeLeaveRow = (booking) => {
  const leave = booking?.booking ? booking : null;
  const bookingRecord = leave?.booking ?? booking;
  const embeddedLeaves = Array.isArray(bookingRecord?.homeLeaves)
    ? bookingRecord.homeLeaves
    : [];
  const selectedLeave =
    leave ??
    embeddedLeaves.find((item) => item.status === "ACTIVE") ??
    embeddedLeaves[0] ??
    {};

  return {
    id: bookingRecord?.id,
    booking_id: bookingRecord?.bookingNumber ?? "",
    name: bookingRecord?.resident?.fullName ?? "",
    room: bookingRecord?.bed?.room?.name ?? "",
    started_at: selectedLeave.startedAt?.slice(0, 10) ?? "",
    returned_at: selectedLeave.returnedAt?.slice(0, 10) ?? "",
    reason: selectedLeave.reason ?? "",
    status: selectedLeave.status ?? "",
  };
};

/*
 * The home leave segment reads its own records
 * instead of the booking list.
 */
export default function FrontDesk() {
  const { hasPermission } = useAuth();
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [search, setSearch] = useState("");
  const [locations, setLocations] = useState([]);
  const [filterLocationId, setFilterLocationId] = useState("");
  const [filterFloorId, setFilterFloorId] = useState("");
  const [segment, setSegment] = useState("arrival");
  const [sortConfig, setSortConfig] = useState({
    key: null,
    direction: "asc",
  });
  const [bookingList, setBookingList] = useState([]);
  const [bookingPagination, setBookingPagination] = useState({
    total: 0,
    totalPages: 1,
  });
  const [bookingCounts, setBookingCounts] = useState({
    arrival: 0,
    "in-house": 0,
    "near-end": 0,
    departure: 0,
  });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [isSavingAction, setIsSavingAction] = useState(false);
  const [sendingReminderId, setSendingReminderId] = useState(null);
  const [actionError, setActionError] = useState("");
  const [actionSuccess, setActionSuccess] = useState("");
  const [extendingRow, setExtendingRow] = useState(null);
  const [extensionDate, setExtensionDate] = useState("");
  const [homeLeaveList, setHomeLeaveList] = useState([]);
  const [homeLeaveRow, setHomeLeaveRow] = useState(null);
  const [isHomeLeaveModalOpen, setIsHomeLeaveModalOpen] = useState(false);
  const [homeLeaveBookings, setHomeLeaveBookings] = useState([]);
  const [homeLeaveBookingId, setHomeLeaveBookingId] = useState("");
  const [isLoadingHomeLeaveBookings, setIsLoadingHomeLeaveBookings] =
    useState(false);
  const [homeLeaveStartedAt, setHomeLeaveStartedAt] = useState("");
  const [homeLeaveReason, setHomeLeaveReason] = useState("");
  const [editingRow, setEditingRow] = useState(null);
  const [deletingRow, setDeletingRow] = useState(null);
  const [cancellingBooking, setCancellingBooking] = useState(null);
  const [cancelReason, setCancelReason] = useState("");
  const [checkingInBooking, setCheckingInBooking] = useState(null);
  const [checkingOutBooking, setCheckingOutBooking] = useState(null);
  const [selectedFrontdeskIds, setSelectedFrontdeskIds] = useState([]);
  const [isSelectingAll, setIsSelectingAll] = useState(false);
  const [bulkFrontdeskAction, setBulkFrontdeskAction] = useState(null);
  const [viewingBookingId, setViewingBookingId] = useState(null);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isExportAllOpen, setIsExportAllOpen] = useState(false);
  const [startDate, setStartDate] = useState(getTodayKey);
  const [endDate, setEndDate] = useState(getTodayKey);

  const today = getTodayKey();
  const isCurrentRange = startDate === today && endDate === today;
  const selectedRangeLabel = useMemo(() => {
    const format = (value) =>
      selectedDateFormatter.format(new Date(`${value}T00:00:00`));

    return startDate === endDate
      ? format(startDate)
      : `${format(startDate)} - ${format(endDate)}`;
  }, [startDate, endDate]);
  const exportFilename = useMemo(() => {
    return `${segment.replaceAll("_", "-")}-${formatFilenameDate(startDate)}${startDate === endDate ? "" : `-to-${formatFilenameDate(endDate)}`}.xlsx`;
  }, [segment, startDate, endDate]);
  const exportAllFilename = useMemo(() => {
    return `frontdesk-all-${formatFilenameDate(startDate)}${startDate === endDate ? "" : `-to-${formatFilenameDate(endDate)}`}.xlsx`;
  }, [startDate, endDate]);

  const handleStartDateChange = (value) => {
    if (!value) return;

    setStartDate(value);
    if (value > endDate) setEndDate(value);
    setCurrentPage(1);
    setActionSuccess("");
  };

  const handleEndDateChange = (value) => {
    if (!value) return;

    setEndDate(value);
    if (value < startDate) setStartDate(value);
    setCurrentPage(1);
    setActionSuccess("");
  };

  const handleSegmentChange = (nextSegment) => {
    setSegment(nextSegment);
    setCurrentPage(1);
    setError("");
    setActionError("");
    setActionSuccess("");
  };

  const isHomeLeave = segment === "home_leave";
  const activeSegment = SEGMENTS.find((item) => item.id === segment);

  const loadBookings = useCallback(async () => {
    setIsLoading(true);
    setError("");
    try {
      const buildParams = (tab) => {
        const params = new URLSearchParams({
          tab: toApiTab(tab),
          page: tab === segment ? String(currentPage) : "1",
          limit: tab === segment ? String(pageSize) : "1",
          startDate,
          endDate,
          ...(isCurrentRange ? {} : { history: "true" }),
        });
        if (tab === "in-house" && isCurrentRange)
          params.set("status", "IN_HOUSE");
        if (search.trim()) params.set("search", search.trim());
        if (filterLocationId) params.set("locationId", filterLocationId);
        if (filterFloorId) params.set("floorId", filterFloorId);
        return params;
      };

      const countRequests = BOOKING_TABS.filter((tab) => tab !== segment).map(
        async (tab) => {
          const params =
            tab === "home_leave"
              ? new URLSearchParams({
                  page: "1",
                  limit: "1",
                  startedAtFrom: startDate,
                  startedAtTo: endDate,
                  ...(isCurrentRange ? { status: "ACTIVE" } : {}),
                  ...(search.trim() ? { search: search.trim() } : {}),
                  ...(filterLocationId ? { locationId: filterLocationId } : {}),
                  ...(filterFloorId ? { floorId: filterFloorId } : {}),
                })
              : buildParams(tab);
          const countResponse = await apiRequest(
            tab === "home_leave"
              ? `/api/booking/home-leaves?${params.toString()}`
              : `/api/booking?${params.toString()}`,
          );
          return [tab, Number(countResponse?.pagination?.total ?? 0)];
        },
      );

      const homeLeaveParams = new URLSearchParams({
        page: String(currentPage),
        limit: String(pageSize),
        startedAtFrom: startDate,
        startedAtTo: endDate,
        ...(isCurrentRange ? { status: "ACTIVE" } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(filterLocationId ? { locationId: filterLocationId } : {}),
        ...(filterFloorId ? { floorId: filterFloorId } : {}),
      });
      const [response, ...otherCounts] = await Promise.all([
        apiRequest(
          segment === "home_leave"
            ? `/api/booking/home-leaves?${homeLeaveParams}`
            : `/api/booking?${buildParams(segment).toString()}`,
        ),
        ...countRequests,
      ]);
      const pagination = response?.pagination ?? {};
      const total = Number(pagination.total ?? 0);
      setBookingCounts({
        ...Object.fromEntries(otherCounts),
        [segment]: total,
      });
      const records = Array.isArray(response?.data) ? response.data : [];
      setSelectedFrontdeskIds([]);
      if (segment === "home_leave") {
        setHomeLeaveList(records.map(toHomeLeaveRow));
      } else {
        setBookingList(
          records.map((booking) => ({
            ...booking,
            room: booking.bed?.room?.name ?? "",
            guest: {
              name: booking.resident?.fullName ?? "",
              gender: booking.resident?.gender ?? "",
              country: booking.resident?.nationality ?? "",
              dept: booking.resident?.department ?? "",
              company: booking.resident?.company ?? "",
              meal_type: booking.resident?.mealType ?? "",
            },
            booked_at: booking.createdAt?.slice(0, 10) ?? "",
            started_at: booking.startedAt?.slice(0, 10) ?? "",
            ended_at: booking.endedAt?.slice(0, 10) ?? "",
          })),
        );
      }
      const totalPages = Math.max(
        1,
        Number(pagination.totalPages ?? Math.ceil(total / pageSize)),
      );
      setBookingPagination({ total, totalPages });
      if (currentPage > totalPages) setCurrentPage(totalPages);
    } catch (err) {
      setError(err.message || "Failed to load bookings.");
      setBookingList([]);
      setHomeLeaveList([]);
      setBookingPagination({ total: 0, totalPages: 1 });
    } finally {
      setIsLoading(false);
    }
  }, [
    currentPage,
    pageSize,
    isCurrentRange,
    search,
    filterLocationId,
    filterFloorId,
    segment,
    startDate,
    endDate,
  ]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadBookings();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadBookings]);

  const loadLocations = useCallback(async () => {
    try {
      const response = await apiRequest("/api/location");
      setLocations(response?.data ?? []);
    } catch (err) {
      setError(err.message || "Failed to load locations.");
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadLocations();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadLocations]);

  useEffect(() => {
    if (!actionSuccess) return undefined;

    const timer = window.setTimeout(() => setActionSuccess(""), 5000);

    return () => window.clearTimeout(timer);
  }, [actionSuccess]);

  const segmentCounts = bookingCounts;
  const activeSegmentCount = segmentCounts[segment] ?? 0;
  const activeSegmentNeedsAction =
    isCurrentRange && ALERT_SEGMENTS.has(segment) && activeSegmentCount > 0;
  const segmentBookings = isHomeLeave ? homeLeaveList : bookingList;

  /*
   * Booking rows share the edit and delete modals. Home leave rows are
   * managed through the start and return actions instead.
   */
  const activeSchema = addFormSchemas.booking;

  const handleEditRow = (values) => {
    setBookingList((prev) =>
      prev.map((row) =>
        row === editingRow ? buildRow(activeSchema, values, row) : row,
      ),
    );
  };

  const handleDeleteRow = () => {
    setBookingList((prev) => prev.filter((row) => row !== deletingRow));
  };

  const performBookingAction = async (booking, action, body) => {
    setIsSavingAction(true);
    setActionError("");
    setActionSuccess("");
    try {
      await apiRequest(`/api/booking/${booking.id}/${action}`, {
        method: "POST",
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      await loadBookings();

      const getMessage = ACTION_SUCCESS_MESSAGES[action];
      if (getMessage) {
        const name =
          booking.guest?.name ||
          booking.resident?.fullName ||
          booking.name ||
          "Resident";

        setActionSuccess(getMessage(name));
      }

      setExtendingRow(null);
      return true;
    } catch (err) {
      setActionError(err.message || "Booking action failed.");
      return false;
    } finally {
      setIsSavingAction(false);
    }
  };

  const selectedFrontdeskSet = useMemo(
    () => new Set(selectedFrontdeskIds),
    [selectedFrontdeskIds],
  );
  const allFrontdeskSelected =
    bookingPagination.total > 0 &&
    selectedFrontdeskIds.length === bookingPagination.total;
  const someFrontdeskSelected =
    selectedFrontdeskIds.length > 0 && !allFrontdeskSelected;

  const toggleFrontdeskSelection = (id) => {
    setSelectedFrontdeskIds((previous) =>
      previous.includes(id)
        ? previous.filter((selectedId) => selectedId !== id)
        : [...previous, id],
    );
  };

  const toggleAllFrontdesk = async () => {
    if (allFrontdeskSelected) {
      setSelectedFrontdeskIds([]);
      return;
    }

    setIsSelectingAll(true);
    setError("");

    try {
      const params = new URLSearchParams({
        idsOnly: "true",
        tab: toApiTab(segment),
        startDate,
        endDate,
        ...(isCurrentRange ? {} : { history: "true" }),
      });
      if (segment === "in-house" && isCurrentRange)
        params.set("status", "IN_HOUSE");
      if (search.trim()) params.set("search", search.trim());
      if (filterLocationId) params.set("locationId", filterLocationId);
      if (filterFloorId) params.set("floorId", filterFloorId);

      const response = await apiRequest(`/api/booking?${params.toString()}`);

      setSelectedFrontdeskIds(
        Array.isArray(response?.ids) ? response.ids : [],
      );
    } catch (err) {
      setError(err.message || "Failed to select all bookings.");
    } finally {
      setIsSelectingAll(false);
    }
  };

  const runBulkFrontdeskAction = async () => {
    if (!bulkFrontdeskAction || !selectedFrontdeskIds.length) return;
    const action = bulkFrontdeskAction;
    setIsSavingAction(true);
    setActionError("");
    setActionSuccess("");
    setBulkFrontdeskAction(null);
    try {
      const results = await Promise.allSettled(
        selectedFrontdeskIds.map((id) =>
          apiRequest(`/api/booking/${id}/${action}`, {
            method: "POST",
            ...(action === "cancel"
              ? { body: JSON.stringify({ reason: "Bulk cancellation requested" }) }
              : {}),
          }),
        ),
      );
      const succeededCount = results.filter((result) => result.status === "fulfilled").length;
      const failedCount = results.length - succeededCount;
      setActionSuccess(
        `${action === "send-reminder" ? `${succeededCount} reminder email${succeededCount === 1 ? "" : "s"} sent` : `${succeededCount} booking${succeededCount === 1 ? "" : "s"} ${action === "check-in" ? "checked in" : action === "check-out" ? "checked out" : "cancellation request sent"}`}${failedCount ? `; ${failedCount} failed` : "."}`,
      );
      if (failedCount) setActionError(`${failedCount} selected booking action${failedCount === 1 ? "" : "s"} failed. Review the refreshed list and retry if needed.`);
      await loadBookings();
    } catch (err) {
      setActionError(err.message || "Bulk booking action failed.");
    } finally {
      setIsSavingAction(false);
    }
  };

  const sendReminder = async (booking) => {
    setSendingReminderId(booking.id);
    try {
      await performBookingAction(booking, "send-reminder");
    } finally {
      setSendingReminderId(null);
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

    const succeeded = await performBookingAction(cancellingBooking, "cancel", {
      reason,
    });
    if (succeeded) {
      setCancellingBooking(null);
      setCancelReason("");
    }
  };

  const submitExtension = (event) => {
    event.preventDefault();
    if (
      !extendingRow ||
      !extensionDate ||
      extensionDate <= extendingRow.ended_at
    ) {
      setActionError("Choose an end date later than the current end date.");
      return;
    }
    performBookingAction(extendingRow, "extend", {
      endedAt: new Date(`${extensionDate}T00:00:00.000Z`).toISOString(),
    });
  };

  const openHomeLeaveModal = (booking) => {
    setActionError("");
    setHomeLeaveRow(booking);
    setHomeLeaveBookingId(booking.id);
    setIsHomeLeaveModalOpen(true);
    setHomeLeaveStartedAt(getTodayKey());
    setHomeLeaveReason("");
  };

  const openCreateHomeLeave = async () => {
    setActionError("");
    setHomeLeaveRow(null);
    setHomeLeaveBookings([]);
    setHomeLeaveBookingId("");
    setIsHomeLeaveModalOpen(true);
    setHomeLeaveStartedAt(getTodayKey());
    setHomeLeaveReason("");
    setIsLoadingHomeLeaveBookings(true);

    try {
      const params = new URLSearchParams({
        tab: "in-house",
        status: "IN_HOUSE",
        page: "1",
        limit: "100",
        date: getTodayKey(),
      });
      const response = await apiRequest(`/api/booking?${params.toString()}`);
      const records = Array.isArray(response?.data) ? response.data : [];

      setHomeLeaveBookings(
        records.map((booking) => ({
          id: booking.id,
          bookingNumber: booking.bookingNumber ?? "",
          name: booking.resident?.fullName ?? "",
          room: booking.bed?.room?.name ?? "",
        })),
      );
    } catch (err) {
      setActionError(err.message || "Failed to load in-house bookings.");
    } finally {
      setIsLoadingHomeLeaveBookings(false);
    }
  };

  const closeHomeLeaveModal = () => {
    if (isSavingAction) return;

    setIsHomeLeaveModalOpen(false);
    setHomeLeaveRow(null);
    setHomeLeaveBookingId("");
    setActionError("");
  };

  const selectedHomeLeaveBooking =
    homeLeaveRow ??
    homeLeaveBookings.find((booking) => booking.id === homeLeaveBookingId) ??
    null;

  const submitHomeLeave = async (event) => {
    event.preventDefault();

    if (!selectedHomeLeaveBooking) {
      setActionError("Select an in-house booking.");
      return;
    }

    if (!homeLeaveStartedAt) {
      setActionError("Choose a home leave start date.");
      return;
    }

    const succeeded = await performBookingAction(
      selectedHomeLeaveBooking,
      "home-leaves",
      {
        startedAt: new Date(
          `${homeLeaveStartedAt}T00:00:00.000Z`,
        ).toISOString(),
        reason: homeLeaveReason.trim(),
      },
    );

    if (succeeded) {
      setIsHomeLeaveModalOpen(false);
      setHomeLeaveRow(null);
      setHomeLeaveBookingId("");
      setHomeLeaveStartedAt("");
      setHomeLeaveReason("");
    }
  };

  const handleSort = (key) => {
    setSortConfig((prev) => ({
      key,
      direction: prev.key === key && prev.direction === "asc" ? "desc" : "asc",
    }));

    setCurrentPage(1);
  };

  const sortedBookings = useMemo(() => {
    if (!sortConfig.key) return segmentBookings;

    return [...segmentBookings].sort((a, b) => {
      let aValue;
      let bValue;

      switch (sortConfig.key) {
        case "booking_id":
          aValue = a.booking_id;
          bValue = b.booking_id;
          break;

        case "room":
          aValue = a.room;
          bValue = b.room;
          break;

        case "guest":
          aValue = a.guest?.name ?? a.name;
          bValue = b.guest?.name ?? b.name;
          break;

        case "gender":
          if (isHomeLeave) return 0;

          aValue = a.guest?.gender;
          bValue = b.guest?.gender;
          break;

        case "country":
          if (isHomeLeave) return 0;

          aValue = a.guest?.country;
          bValue = b.guest?.country;
          break;

        case "dept":
          if (isHomeLeave) return 0;

          aValue = a.guest?.dept;
          bValue = b.guest?.dept;
          break;

        case "meal_type":
          if (isHomeLeave) return 0;

          aValue = a.guest?.meal_type;
          bValue = b.guest?.meal_type;
          break;

        case "started_at":
          aValue = a.started_at;
          bValue = b.started_at;
          break;

        case "ended_at":
          aValue = a.ended_at;
          bValue = b.ended_at;
          break;

        case "status":
          aValue = a.status;
          bValue = b.status;
          break;

        case "notes":
          if (isHomeLeave) return 0;

          aValue = a.notes;
          bValue = b.notes;
          break;

        case "reason":
          if (!isHomeLeave) return 0;

          aValue = a.reason;
          bValue = b.reason;
          break;

        default:
          return 0;
      }

      aValue = (aValue ?? "").toString().toLowerCase();
      bValue = (bValue ?? "").toString().toLowerCase();

      if (aValue < bValue) {
        return sortConfig.direction === "asc" ? -1 : 1;
      }

      if (aValue > bValue) {
        return sortConfig.direction === "asc" ? 1 : -1;
      }

      return 0;
    });
  }, [segmentBookings, isHomeLeave, sortConfig]);

  const totalPages = bookingPagination.totalPages;
  const safePage = Math.min(currentPage, totalPages);

  const pagedBookings = sortedBookings;
  const overdueArrivalCount =
    segment === "arrival" && isCurrentRange
      ? bookingList.filter(
          (booking) => booking.started_at && booking.started_at < getTodayKey(),
        ).length
      : 0;
  const overdueDepartureCount =
    segment === "departure" && isCurrentRange
      ? bookingList.filter(
          (booking) => booking.ended_at && booking.ended_at < getTodayKey(),
        ).length
      : 0;

  const startRow =
    bookingPagination.total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endRow = Math.min(safePage * pageSize, bookingPagination.total);
  const tableColumnCount =
    (isHomeLeave ? 8 : 13) +
    (["arrival", "in-house", "departure", "near-end"].includes(segment) &&
    hasPermission("bookings.create")
      ? 1
      : 0);

  const handleSearchChange = (value) => {
    setSearch(value);
    setCurrentPage(1);
    setActionSuccess("");
  };

  const handleLocationFilterChange = (value) => {
    setFilterLocationId(value);

    // Drop a floor filter that no longer belongs to the selected location.
    if (value) {
      const location = locations.find((item) => item.id === value);
      const floorStillValid = (location?.floors ?? []).some(
        (floor) => floor.id === filterFloorId
      );

      if (!floorStillValid) {
        setFilterFloorId("");
      }
    }

    setCurrentPage(1);
    setActionSuccess("");
  };

  const handleFloorFilterChange = (value) => {
    setFilterFloorId(value);
    setCurrentPage(1);
    setActionSuccess("");
  };

  const locationFilterOptions = useMemo(
    () =>
      locations.map((location) => ({
        value: location.id,
        label: location.name,
      })),
    [locations]
  );

  const floorFilterOptions = useMemo(() => {
    const scopedLocations = filterLocationId
      ? locations.filter((location) => location.id === filterLocationId)
      : locations;

    return scopedLocations.flatMap((location) =>
      (location.floors ?? [])
        .filter((floor) => floor.isActive !== false)
        .map((floor) => ({
          value: floor.id,
          label: filterLocationId
            ? floor.name
            : `${location.name} · ${floor.name}`,
        }))
    );
  }, [locations, filterLocationId]);

  const getBookingRowActions = (booking) => {
    const actions = [];

    if (segment === "arrival" && hasPermission("bookings.create")) {
      actions.push({
        label: "Check In",
        icon: "bi bi-box-arrow-in-right",
        onClick: () => {
          setActionError("");
          setCheckingInBooking(booking);
        },
      });

      actions.push({
        label: "Cancel Booking",
        icon: "bi bi-x-circle",
        danger: true,
        onClick: () => {
          setActionError("");
          setCancelReason("");
          setCancellingBooking(booking);
        },
      });
    }

    if (segment === "near-end" && hasPermission("bookings.create")) {
      actions.push({
        label: "Send Reminder",
        loadingLabel: "Sending...",
        loading: sendingReminderId === booking.id,
        icon: "bi bi-envelope-paper",
        onClick: () => sendReminder(booking),
      });

      actions.push({
        label: "Extend Stay",
        icon: "bi bi-calendar-plus",
        onClick: () => {
          setActionError("");
          setExtensionDate("");
          setExtendingRow(booking);
        },
      });
    }

    if (segment === "departure" && hasPermission("bookings.create")) {
      actions.push({
        label: "Check Out",
        icon: "bi bi-box-arrow-right",
        onClick: () => {
          setActionError("");
          setCheckingOutBooking(booking);
        },
      });
    }

    if (segment === "in-house") {
      if (hasPermission("bookings.create")) {
        actions.push({
          label: "Extend Stay",
          icon: "bi bi-calendar-plus",
          onClick: () => {
            setActionError("");
            setExtensionDate("");
            setExtendingRow(booking);
          },
        });
      }

      if (hasPermission("home.leaves")) {
        actions.push({
          label: "Home Leave",
          icon: "bi bi-door-open",
          onClick: () => openHomeLeaveModal(booking),
        });
      }

      if (hasPermission("bookings.create")) {
        actions.push({
          label: "Check Out",
          icon: "bi bi-box-arrow-right",
          onClick: () => {
            setActionError("");
            setCheckingOutBooking(booking);
          },
        });
      }
    }

    return actions;
  };

  const getHomeLeaveRowActions = (booking) => {
    if (booking.status !== "ACTIVE" || !hasPermission("home.leaves")) {
      return [];
    }

    return [
      {
        label: "Return",
        icon: "bi bi-box-arrow-in-left",
        onClick: () => performBookingAction(booking, "return-from-leave"),
      },
    ];
  };

  return (
    <MainLayout>
      <div className="dashboard">
        {/* HEADER */}
        <div className="dashboard-header">
          <div className="dashboard-header__text">
            <h1 className="dashboard-header__title">
              {activeSegment?.title || "Arrival Schedule"}
              {!(startDate === today && endDate === today)
                ? ` - ${selectedRangeLabel}`
                : ""}
            </h1>

            <div className="frontdesk-filters">
              <label className="frontdesk-date">
                <i className="bi bi-calendar3" aria-hidden="true" />
                <span>From</span>
                <input
                  type="date"
                  aria-label="Filter start date"
                  value={startDate}
                  max={endDate}
                  onChange={(event) =>
                    handleStartDateChange(event.target.value)
                  }
                />
              </label>
              <label className="frontdesk-date">
                <i className="bi bi-calendar3" aria-hidden="true" />
                <span>To</span>
                <input
                  type="date"
                  aria-label="Filter end date"
                  value={endDate}
                  min={startDate}
                  max={getTodayKey()}
                  onChange={(event) => handleEndDateChange(event.target.value)}
                />
              </label>

              <details className="frontdesk-view">
                <summary className="btn btn-neutral frontdesk-view__trigger">
                  <span
                    className={`frontdesk-segment__dot${activeSegmentNeedsAction ? "" : " is-hidden"}`}
                    aria-hidden={!activeSegmentNeedsAction}
                    aria-label={
                      activeSegmentNeedsAction
                        ? `${activeSegment?.label} needs action`
                        : undefined
                    }
                  />
                  {activeSegment?.label}
                  <span className="frontdesk-segment__count">
                    {activeSegmentCount}
                  </span>
                  <i className="bi bi-chevron-down" aria-hidden="true" />
                </summary>
                <div className="frontdesk-view__menu">
                  {SEGMENTS.map((item) => {
                    const itemCount = segmentCounts[item.id] ?? 0;
                    const needsAction =
                      isCurrentRange &&
                      ALERT_SEGMENTS.has(item.id) &&
                      itemCount > 0;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`frontdesk-view__option${segment === item.id ? " is-active" : ""}`}
                        onClick={(event) => {
                          handleSegmentChange(item.id);
                          event.currentTarget
                            .closest("details")
                            ?.removeAttribute("open");
                        }}
                      >
                        <span
                          className={`frontdesk-segment__dot${needsAction ? "" : " is-hidden"}`}
                          aria-hidden={!needsAction}
                          aria-label={
                            needsAction
                              ? `${item.label} needs action`
                              : undefined
                          }
                        />
                        <span className="frontdesk-view__option-label">
                          {item.label}
                        </span>
                        <span className="frontdesk-segment__count">
                          {itemCount}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </details>
            </div>
          </div>
        </div>

        {/* TOOLBAR */}
        <div className="bookings-toolbar form-actions frontdesk-toolbar">
          <div className="bookings-toolbar__filters">
            <label className="history-search">
              <i className="bi bi-search" aria-hidden="true" />
              <input
                type="search"
                aria-label={
                  isHomeLeave ? "Search home leaves" : "Search bookings"
                }
                placeholder={
                  isHomeLeave
                    ? "Search by booking ID or name..."
                    : "Search by room, guest, country, status..."
                }
                value={search}
                onChange={(event) => handleSearchChange(event.target.value)}
              />
            </label>

            <label className="calendar-date-filter">
              <span>Location</span>
              <select
                aria-label="Filter by location"
                value={filterLocationId}
                onChange={(event) =>
                  handleLocationFilterChange(event.target.value)
                }
              >
                <option value="">All locations</option>
                {locationFilterOptions.map((location) => (
                  <option key={location.value} value={location.value}>
                    {location.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="calendar-date-filter">
              <span>Floor</span>
              <select
                aria-label="Filter by floor"
                value={filterFloorId}
                onChange={(event) =>
                  handleFloorFilterChange(event.target.value)
                }
              >
                <option value="">All floors</option>
                {floorFilterOptions.map((floor) => (
                  <option key={floor.value} value={floor.value}>
                    {floor.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="bookings-toolbar__actions">
            {segment === "arrival" && hasPermission("bookings.create") && (
              <>
                {selectedFrontdeskIds.length > 0 && (
                  <>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={isSavingAction}
                      onClick={() => setBulkFrontdeskAction("check-in")}
                    >
                      Check In Selected ({selectedFrontdeskIds.length})
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={isSavingAction}
                      onClick={() => setBulkFrontdeskAction("cancel")}
                    >
                      Cancel Selected ({selectedFrontdeskIds.length})
                    </button>
                  </>
                )}
              </>
            )}
            {["in-house", "departure"].includes(segment) && hasPermission("bookings.create") && selectedFrontdeskIds.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={isSavingAction}
                onClick={() => setBulkFrontdeskAction("check-out")}
              >
                Check Out Selected ({selectedFrontdeskIds.length})
              </button>
            )}
            {segment === "near-end" && hasPermission("bookings.create") && selectedFrontdeskIds.length > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={isSavingAction}
                onClick={() => setBulkFrontdeskAction("send-reminder")}
              >
                Send Reminder Selected ({selectedFrontdeskIds.length})
              </button>
            )}
            <button
              type="button"
              className="btn btn-neutral"
              onClick={() => setIsExportModalOpen(true)}
            >
              <i className="bi bi-file-earmark-excel" aria-hidden="true" />{" "}
              Export Tab
            </button>
            <button
              type="button"
              className="btn btn-neutral"
              onClick={() => setIsExportAllOpen(true)}
            >
              <i
                className="bi bi-file-earmark-spreadsheet"
                aria-hidden="true"
              />{" "}
              Export All Tabs
            </button>
            {isHomeLeave && (
              <FlexibleButton
                type="button"
                permission="home.leaves"
                className="btn btn-primary"
                onClick={openCreateHomeLeave}
              >
                <i className="bi bi-plus-lg" aria-hidden="true" /> Create Home
                Leave
              </FlexibleButton>
            )}
          </div>
        </div>

        {/* TABLE CARD */}
        <section className="table-card content">
          {actionSuccess && (
            <div className="frontdesk-overdue-alert" role="status">
              {actionSuccess}
            </div>
          )}
          {overdueArrivalCount > 0 && (
            <div className="frontdesk-overdue-alert" role="alert">
              {overdueArrivalCount} arrival
              {overdueArrivalCount === 1 ? " has" : "s have"} passed the start
              date
            </div>
          )}
          {overdueDepartureCount > 0 && (
            <div className="frontdesk-overdue-alert" role="alert">
              {overdueDepartureCount} departure
              {overdueDepartureCount === 1 ? " has" : "s have"} passed the end
              date
            </div>
          )}
          <div className="office-table-wrapper">
            <table className="office-table">
              <thead>
                <tr>
                  {["arrival", "in-house", "departure", "near-end"].includes(segment) && hasPermission("bookings.create") && (
                    <th className="table-col-check">
                      <input
                        type="checkbox"
                        className="table-checkbox"
                        aria-label={`Select all ${segment === "arrival" ? "arrivals" : segment === "departure" ? "departures" : segment === "near-end" ? "near-end bookings" : "in-house bookings"}`}
                        checked={allFrontdeskSelected}
                        disabled={isLoading || bookingPagination.total === 0 || isSelectingAll}
                        onChange={toggleAllFrontdesk}
                        ref={(element) => {
                          if (element) element.indeterminate = someFrontdeskSelected;
                        }}
                      />
                    </th>
                  )}
                  <th className="table-col-no">No</th>

                  {isHomeLeave ? (
                    <>
                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("booking_id")}
                        >
                          Booking ID
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("guest")}
                        >
                          Name
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("room")}
                        >
                          Room
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("started_at")}
                        >
                          Leave Started
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("reason")}
                        >
                          Reason
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("status")}
                        >
                          Status
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>Action</th>
                    </>
                  ) : (
                    <>
                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("room")}
                        >
                          Room
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("guest")}
                        >
                          Guest
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("gender")}
                        >
                          Gender
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("country")}
                        >
                          Country
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("dept")}
                        >
                          Company
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("meal_type")}
                        >
                          Meal Type
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>Created At</th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("started_at")}
                        >
                          Start Date
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("ended_at")}
                        >
                          End Date
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>
                        <button
                          type="button"
                          className="table-sort"
                          onClick={() => handleSort("status")}
                        >
                          Current Status
                          <i
                            className="bi bi-sort-alpha-down"
                            aria-hidden="true"
                          />
                        </button>
                      </th>

                      <th>Action</th>
                    </>
                  )}
                </tr>
              </thead>

              <tbody>
                {error ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="muted">
                      {error}
                    </td>
                  </tr>
                ) : isLoading ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="muted">
                      Loading {activeSegment.label.toLowerCase()}...
                    </td>
                  </tr>
                ) : pagedBookings.length === 0 ? (
                  <tr>
                    <td colSpan={tableColumnCount} className="muted">
                      No {activeSegment.label.toLowerCase()} found.
                    </td>
                  </tr>
                ) : (
                  pagedBookings.map((booking, index) => (
                    <tr
                      key={isHomeLeave ? booking.booking_id : booking.id}
                      className={
                        (segment === "arrival" &&
                          isCurrentRange &&
                          booking.started_at &&
                          booking.started_at < getTodayKey()) ||
                        (segment === "departure" &&
                          isCurrentRange &&
                          booking.ended_at &&
                          booking.ended_at < getTodayKey())
                          ? "frontdesk-row--overdue"
                          : ""
                      }
                    >
                      {["arrival", "in-house", "departure", "near-end"].includes(segment) && hasPermission("bookings.create") && (
                        <td className="table-col-check">
                          <input
                            type="checkbox"
                            className="table-checkbox"
                            aria-label={`Select booking ${booking.bookingNumber || booking.guest?.name || ""}`}
                            checked={selectedFrontdeskSet.has(booking.id)}
                            onChange={() => toggleFrontdeskSelection(booking.id)}
                          />
                        </td>
                      )}
                      <td className="table-col-no">
                        {(safePage - 1) * pageSize + index + 1}
                      </td>

                      {isHomeLeave ? (
                        <>
                          <td>
                            <strong>{booking.booking_id || "-"}</strong>
                          </td>

                          <td>{booking.name || "-"}</td>
                          <td>{booking.room || "-"}</td>

                          <td>{booking.started_at || "-"}</td>

                          <td>{booking.reason || "-"}</td>

                          <td>{booking.status || "-"}</td>

                          <td>
                            <TableRowActions
                              label="home leave"
                              rowLabel={booking.name}
                              onView={() => setViewingBookingId(booking.id)}
                              actions={
                                isCurrentRange
                                  ? getHomeLeaveRowActions(booking)
                                  : []
                              }
                              permission={null}
                            />
                          </td>
                        </>
                      ) : (
                        <>
                          <td>
                            <strong>{booking.room || "-"}</strong>
                          </td>

                          <td>{booking.guest?.name || "-"}</td>

                          <td>{booking.guest?.gender || "-"}</td>

                          <td>{booking.guest?.country || "-"}</td>

                          <td>{booking.guest?.company || "-"}</td>

                          <td>{booking.guest?.meal_type || "-"}</td>

                          <td>{booking.booked_at || "-"}</td>

                          <td>{booking.started_at || "-"}</td>

                          <td>{booking.ended_at || "-"}</td>

                          <td>
                            <span
                              className={`booking-status booking-status--${booking.status?.toLowerCase()}`}
                            >
                              {booking.status || "-"}
                            </span>
                          </td>

                          <td>
                            <TableRowActions
                              label="booking"
                              rowLabel={booking.guest?.name}
                              onView={() => setViewingBookingId(booking.id)}
                              actions={
                                isCurrentRange
                                  ? getBookingRowActions(booking)
                                  : []
                              }
                              permission={null}
                            />
                          </td>
                        </>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* PAGINATION */}
          <div className="office-pagination">
            <span className="office-page-info">
              Showing {startRow}–{endRow} of {bookingPagination.total}{" "}
              {activeSegment.label.toLowerCase()}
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
                disabled={isLoading || safePage <= 1}
                onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
              >
                <i className="bi bi-chevron-left" aria-hidden="true" />
                Prev
              </button>

              <span className="office-page-info">
                Page {safePage} of {totalPages}
              </span>

              <button
                type="button"
                className="btn btn-neutral"
                disabled={isLoading || safePage >= totalPages}
                onClick={() =>
                  setCurrentPage((prev) => Math.min(totalPages, prev + 1))
                }
              >
                Next
                <i className="bi bi-chevron-right" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      </div>

      {editingRow && !isHomeLeave && (
        <BookingModal
          mode="edit"
          initialValues={editingRow}
          onClose={() => setEditingRow(null)}
          onSubmit={handleEditRow}
        />
      )}

      {deletingRow && (
        <ConfirmModal
          title={`Delete ${activeSchema.entity}`}
          message={`Delete this ${activeSchema.entity.toLowerCase()}? This cannot be undone.`}
          confirmLabel="Delete"
          danger
          onClose={() => setDeletingRow(null)}
          onConfirm={handleDeleteRow}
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
              <h2 className="modal__title" id="cancel-booking-title">
                Cancel booking
              </h2>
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
              Cancel the booking for{" "}
              {cancellingBooking.guest?.name || "this resident"}? This cannot be
              undone.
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
              <button
                type="submit"
                className="btn btn-danger"
                disabled={isSavingAction}
              >
                {isSavingAction ? "Cancelling..." : "Cancel Booking"}
              </button>
            </div>
          </form>
        </div>
      )}

      {checkingOutBooking && (
        <ConfirmModal
          title="Check out booking"
          message={`Check out ${checkingOutBooking.guest?.name || "this resident"}? This cannot be undone.`}
          confirmLabel="Check Out"
          onClose={() => setCheckingOutBooking(null)}
          onConfirm={() =>
            performBookingAction(checkingOutBooking, "check-out")
          }
        />
      )}

      {viewingBookingId && (
        <BookingDetailsModal
          bookingId={viewingBookingId}
          onClose={() => setViewingBookingId(null)}
        />
      )}

      {checkingInBooking && (
        <BookingDetailsModal
          bookingId={checkingInBooking.id}
          title="Confirm Check In"
          confirmLabel="Check In"
          isSubmitting={isSavingAction}
          actionError={actionError}
          onClose={() => {
            if (!isSavingAction) setCheckingInBooking(null);
          }}
          onConfirm={async () => {
            const succeeded = await performBookingAction(
              checkingInBooking,
              "check-in",
            );
            if (succeeded) setCheckingInBooking(null);
          }}
        />
      )}

      {bulkFrontdeskAction && (
        <ConfirmModal
          title={bulkFrontdeskAction === "check-in" ? "Check in selected bookings" : bulkFrontdeskAction === "check-out" ? "Check out selected bookings" : bulkFrontdeskAction === "send-reminder" ? "Send reminders to selected bookings" : "Cancel selected bookings"}
          message={bulkFrontdeskAction === "check-in"
            ? `Check in ${selectedFrontdeskIds.length} selected bookings without opening individual validation?`
            : bulkFrontdeskAction === "check-out"
              ? `Check out ${selectedFrontdeskIds.length} selected bookings? This cannot be undone.`
              : bulkFrontdeskAction === "send-reminder"
                ? `Send reminder emails to ${selectedFrontdeskIds.length} selected residents?`
                : `Send cancellation requests for ${selectedFrontdeskIds.length} selected bookings?`}
          confirmLabel={bulkFrontdeskAction === "check-in" ? "Check In" : bulkFrontdeskAction === "check-out" ? "Check Out" : bulkFrontdeskAction === "send-reminder" ? "Send Reminders" : "Cancel Bookings"}
          danger={bulkFrontdeskAction === "cancel"}
          onClose={() => setBulkFrontdeskAction(null)}
          onConfirm={runBulkFrontdeskAction}
        />
      )}

      {extendingRow && (
        <div
          className="modal-overlay"
          onMouseDown={() => !isSavingAction && setExtendingRow(null)}
        >
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="extend-booking-title"
            onSubmit={submitExtension}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal__header">
              <h2 className="modal__title" id="extend-booking-title">
                Extend Stay
              </h2>
              <button
                type="button"
                className="modal__close"
                onClick={() => setExtendingRow(null)}
                aria-label="Close"
                disabled={isSavingAction}
              >
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </div>
            <p className="modal__message">
              Choose a new end date for{" "}
              {extendingRow.guest?.name || "this booking"}.
            </p>
            <label className="frontdesk-date">
              <span>New end date</span>
              <input
                type="date"
                required
                min={extendingRow.ended_at}
                value={extensionDate}
                onChange={(event) => setExtensionDate(event.target.value)}
              />
            </label>
            {actionError && <p role="alert">{actionError}</p>}
            <div className="modal__actions">
              <button
                type="button"
                className="btn btn-neutral"
                onClick={() => setExtendingRow(null)}
                disabled={isSavingAction}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={isSavingAction}
              >
                {isSavingAction ? "Saving..." : "Extend Stay"}
              </button>
            </div>
          </form>
        </div>
      )}

      {isHomeLeaveModalOpen && (
        <div className="modal-overlay" onMouseDown={closeHomeLeaveModal}>
          <form
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="home-leave-title"
            onSubmit={submitHomeLeave}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal__header">
              <h2 className="modal__title" id="home-leave-title">
                {homeLeaveRow ? "Start Home Leave" : "Create Home Leave"}
              </h2>
              <button
                type="button"
                className="modal__close"
                onClick={closeHomeLeaveModal}
                aria-label="Close"
                disabled={isSavingAction}
              >
                <i className="bi bi-x-lg" aria-hidden="true" />
              </button>
            </div>
            <p className="modal__message">
              {homeLeaveRow
                ? `Record home leave for ${homeLeaveRow.guest?.name || "this resident"}.`
                : "Choose an in-house booking to start home leave."}
            </p>
            <div className="form-stack">
              {!homeLeaveRow && (
                <label className="form-field">
                  <span>In-house booking</span>
                  <select
                    required
                    value={homeLeaveBookingId}
                    onChange={(event) => {
                      setHomeLeaveBookingId(event.target.value);
                      setActionError("");
                    }}
                    disabled={isLoadingHomeLeaveBookings || isSavingAction}
                  >
                    <option value="">
                      {isLoadingHomeLeaveBookings
                        ? "Loading in-house bookings..."
                        : homeLeaveBookings.length === 0
                          ? "No in-house bookings available"
                          : "Select a booking"}
                    </option>
                    {homeLeaveBookings.map((booking) => (
                      <option key={booking.id} value={booking.id}>
                        {booking.bookingNumber} - {booking.name} ({booking.room}
                        )
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="form-field">
                <span>Leave start date</span>
                <input
                  type="date"
                  required
                  value={homeLeaveStartedAt}
                  onChange={(event) =>
                    setHomeLeaveStartedAt(event.target.value)
                  }
                />
              </label>
              <label className="form-field">
                <span>Reason</span>
                <input
                  type="text"
                  placeholder="Optional reason"
                  value={homeLeaveReason}
                  onChange={(event) => setHomeLeaveReason(event.target.value)}
                />
              </label>
            </div>
            {actionError && <p role="alert">{actionError}</p>}
            <div className="modal__actions">
              <button
                type="button"
                className="btn btn-neutral"
                onClick={closeHomeLeaveModal}
                disabled={isSavingAction}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={isSavingAction}
              >
                {isSavingAction
                  ? "Saving..."
                  : homeLeaveRow
                    ? "Start Home Leave"
                    : "Create Home Leave"}
              </button>
            </div>
          </form>
        </div>
      )}

      {actionError &&
        !extendingRow &&
        !isHomeLeaveModalOpen &&
        !checkingInBooking &&
        !cancellingBooking && (
          <div className="error-message" role="alert">
            {actionError}
          </div>
        )}
      {isExportModalOpen && (
        <ExportModal
          title={`Export ${activeSegment?.label || "Bookings"}`}
          endpoint="/api/booking/export"
          filename={exportFilename}
          entityLabel="bookings"
          filterFields={EXPORT_FILTER_FIELDS}
          initialFilters={{ search }}
          extraParams={{
            frontdeskTab: segment,
            startDate,
            endDate,
            frontdeskHistory: isCurrentRange ? "false" : "true",
          }}
          onClose={() => setIsExportModalOpen(false)}
        />
      )}
      {isExportAllOpen && (
        <ExportModal
          title={`Export All Tabs - ${selectedRangeLabel}`}
          endpoint="/api/booking/frontdesk/export"
          filename={exportAllFilename}
          entityLabel="front desk records"
          showModeSelector={false}
          extraParams={{
            startDate,
            endDate,
            frontdeskHistory: isCurrentRange ? "false" : "true",
          }}
          onClose={() => setIsExportAllOpen(false)}
        />
      )}
    </MainLayout>
  );
}
