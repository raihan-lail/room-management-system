import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import useAuth from "../contexts/useAuth";
import apiRequest from "../api/client";
import BookingCreateModal from "./modals/BookingCreateModal";
import BookingImportModal from "./modals/BookingImportModal";
import BookingTooltip from "./BookingTooltip";
import FlexibleButton from "./FlexibleButtons";
import { getTooltipPosition } from "../utils/tooltip";

const MS_PER_DAY = 1000 * 60 * 60 * 24;

const DAY_WIDTH = 34;

const DRAG_EDGE = 80;

const SCROLL_SPEED = 14;

const BLOCKED_FLASH_MS = 400;

const RANGE_EXTEND_DAYS = 30;

const RANGE_EXTEND_THRESHOLD = 240;

const INITIAL_LEAD_DAYS = 30;

const today = new Date();
const todayString = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
const defaultEndDate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 90);
const defaultEndString = [defaultEndDate.getFullYear(), String(defaultEndDate.getMonth() + 1).padStart(2, "0"), String(defaultEndDate.getDate()).padStart(2, "0")].join("-");

const STATUS_META = {
  in_house: { label: "In house" },
  overdue: { label: "Overdue" },
  confirmed: { label: "Confirmed" },
  in_request: { label: "In request" },
  checked_out: { label: "Checked out" },
  no_show: { label: "No show" },
  archived: { label: "Archived" },
  home_leave: { label: "Home leave" },
  cancelled: { label: "Cancelled" },
  allocated: { label: "Allocated" },
  unknown: { label: "Unknown" },
};

const STATUS_ORDER = [
  "overdue",
  "in_house",
  "confirmed",
  "in_request",
  "checked_out",
  "no_show",
  "home_leave",
  "archived",
  "allocated",
];

const STATUS_FILTER_OPTIONS = [
  "CONFIRMED",
  "IN_HOUSE",
  "HOME_LEAVE",
  "CHECKED_OUT",
  "ALLOCATED",
];

function normalizeStatus(status) {
  const key = String(
    status || ""
  )
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  return key in STATUS_META ? key : "unknown";
}

function statusLabel(status) {
  return STATUS_META[normalizeStatus(status)].label;
}

function guestBadgeLabel(booking, fallback = "Unknown Guest") {
  const name = booking?.guest?.name || fallback;
  const company = booking?.guest?.company;

  return company ? `${name} (${company})` : name;
}

function parseDate(dateStr) {
  if (!dateStr) return null;

  const [year, month, day] = dateStr.split("-").map(Number);

  return new Date(
    Date.UTC(
      year,
      month - 1,
      day
    )
  );
}

function generateDates(start, end) {
  const dates = [];

  const current = parseDate(start);
  const last = parseDate(end);

  if (!current || !last || current > last) {
    return [];
  }

  while (current <= last) {
    dates.push(new Date(current));
    current.setUTCDate(current.getUTCDate() + 1);
  }

  return dates;
}

function dayCount(start, end) {
  const startDate =
    start instanceof Date ? start : parseDate(start);
  const endDate =
    end instanceof Date ? end : parseDate(end);

  if (!startDate || !endDate) {
    return 0;
  }

  return Math.round(
    (endDate - startDate) / MS_PER_DAY
  );
}

function addDays(dateStr, days) {
  const date = parseDate(dateStr);

  if (!date) return null;

  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

function isWeekend(date) {
  const day = date.getUTCDay();

  return day === 0 || day === 6;
}

function formatVisibleDate(date) {
  return date.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function clampMovePreview(container, left, top, width) {
  if (!container) return { left, top, width };

  const rect = container.getBoundingClientRect();
  const clampedWidth = Math.min(width, rect.width);
  const maxLeft = Math.max(rect.left, rect.left + rect.width - clampedWidth);
  const maxTop = Math.max(rect.top, rect.top + rect.height - 38);

  return {
    left: Math.max(rect.left, Math.min(left, maxLeft)),
    top: Math.max(rect.top, Math.min(top, maxTop)),
    width: clampedWidth,
  };
}

function shouldShowRangeDate(startDate, endDate, width) {
  const isMultiDay = Boolean(endDate && endDate !== startDate);

  return width >= (isMultiDay ? 3 : 2) * DAY_WIDTH;
}

function getDateRangeBox(startDate, endDate, rangeStart, dateCount) {
  if (!startDate || !endDate || dateCount === 0) return null;

  if (!parseDate(startDate) || !parseDate(endDate) || !parseDate(rangeStart)) {
    return null;
  }

  const startIndex = dayCount(rangeStart, startDate);
  const endIndex = dayCount(rangeStart, endDate);

  if (!Number.isFinite(startIndex) || !Number.isFinite(endIndex)) {
    return null;
  }

  const boxStart = Math.max(0, Math.min(startIndex, dateCount));
  const boxEnd = Math.max(
    boxStart,
    Math.min(Math.max(startIndex, endIndex) + 1, dateCount)
  );

  if (boxEnd <= boxStart) {
    return null;
  }

  return {
    left: boxStart * DAY_WIDTH,
    width: (boxEnd - boxStart) * DAY_WIDTH,
  };
}

function bookingOverlaps(
  windowStart,
  windowEnd,
  booking
) {
  if (
    !booking?.started_at ||
    !booking?.ended_at
  ) {
    return false;
  }

  const start = parseDate(booking.started_at);
  const end = parseDate(booking.ended_at);
  const calendarStart = parseDate(windowStart);
  const calendarEnd = parseDate(windowEnd);

  if (
    !start ||
    !end ||
    !calendarStart ||
    !calendarEnd
  ) {
    return false;
  }

  /*
   * Booking dates are inclusive on the calendar, so a
   * booking that ends on the window start still covers
   * that day and a booking that starts on the window
   * end still covers that day.
   */
  return start <= calendarEnd && end >= calendarStart;
}

function toCalendarBooking(booking) {
  const bed = booking?.bed;
  const resident = booking?.resident;
  const plannedEnd = String(booking?.endedAt ?? "").slice(0, 10);
  const checkedOutAt = booking?.checkedOutAt ? String(booking.checkedOutAt).slice(0, 10) : "";
  const homeLeaves = Array.isArray(booking?.homeLeaves) ? booking.homeLeaves : [];
  const activeHomeLeave =
    homeLeaves.find((leave) =>
      ["ACTIVE", "UPCOMING"].includes(String(leave?.status).toUpperCase())
    ) ?? homeLeaves[0] ?? null;
  const activeStay = ["IN_HOUSE", "OVERDUE"].includes(booking?.status);
  const overdue = (activeStay || booking?.status === "CHECKED_OUT") && plannedEnd < (checkedOutAt || todayString)
    ? Math.max(1, dayCount(plannedEnd, checkedOutAt || todayString) + 1)
    : 0;
  const isOverdue = activeStay && plannedEnd < todayString;
  /*
   * The end date is the last booked day. An overdue
   * stay is extended through today, while a stay that
   * was checked out releases the remaining planned
   * days from the actual check-out date so they become
   * available for new bookings.
   */
  const calendarEnd = isOverdue
    ? todayString
    : booking?.status === "CHECKED_OUT" && checkedOutAt
      ? checkedOutAt
      : plannedEnd;
  return {
    ...booking,
    status: isOverdue ? "OVERDUE" : booking?.status,
    overdueDays: overdue,
    bedId: booking?.bedId ?? bed?.id,
    bed,
    room: bed?.room?.name ?? "",
    guest: {
      name: resident?.fullName ?? "Unknown resident",
      company: resident?.company ?? "",
      gender: resident?.gender ?? "",
      country: resident?.nationality ?? "",
      site: bed?.room?.floor?.location?.site?.name ?? "",
      dept: resident?.department ?? "",
      meal_type: resident?.mealType ?? "",
      email: resident?.email ?? "",
      phone: resident?.phone ?? "",
    },
    booked_at: booking?.createdAt ? String(booking.createdAt).slice(0, 10) : "",
    started_at: String(booking?.startedAt ?? "").slice(0, 10),
    ended_at: calendarEnd,
    /*
     * The tooltip derives the duration as the difference
     * between start and end, so add the inclusive end day.
     */
    planned_ended_at: addDays(calendarEnd, 1),
    display_ended_at: checkedOutAt || (isOverdue ? todayString : plannedEnd),
    home_leave_started_at: activeHomeLeave?.startedAt
      ? String(activeHomeLeave.startedAt).slice(0, 10)
      : "",
  };
}

function mergeBookings(current, incoming) {
  const bookingMap = new Map(current.map((booking) => [booking.id, booking]));
  incoming.forEach((booking) => {
    bookingMap.set(booking.id, booking);
  });
  return [...bookingMap.values()];
}

async function loadAllPages(path, pageParam, pageSizeParam, baseParams = {}) {
  const firstParams = new URLSearchParams(baseParams);
  firstParams.set(pageParam, "1");
  firstParams.set(pageSizeParam, "100");
  const first = await apiRequest(`${path}?${firstParams.toString()}`);
  const records = Array.isArray(first?.beds) ? first.beds : Array.isArray(first?.data) ? first.data : [];
  const totalPages = Number(first?.pagination?.totalPages ?? 1);
  if (totalPages <= 1) return records;
  const pages = await Promise.all(Array.from({ length: totalPages - 1 }, (_, index) => {
    const params = new URLSearchParams(baseParams);
    params.set(pageParam, String(index + 2));
    params.set(pageSizeParam, "100");
    return apiRequest(`${path}?${params.toString()}`);
  }));
  return records.concat(...pages.map((page) => Array.isArray(page?.beds) ? page.beds : Array.isArray(page?.data) ? page.data : []));
}

export default function CalendarView() {
  const { hasPermission } = useAuth();

  const canCreateBooking =
    hasPermission("bookings.create");

  const [hovered, setHovered] =
    useState(null);

  const [tooltipPosition, setTooltipPosition] =
    useState(null);

  const [search, setSearch] =
    useState("");
  const [filtersVisible, setFiltersVisible] = useState(true);

  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedFloor, setSelectedFloor] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  const [startDate, setStartDate] =
    useState("");

  const [endDate, setEndDate] =
    useState("");

  const [calendarEnd, setCalendarEnd] =
    useState(defaultEndString);

  const [leadDays, setLeadDays] =
    useState(INITIAL_LEAD_DAYS);

  const calendarRef = useRef(null);

  const [visibleStart, setVisibleStart] =
    useState(null);

  const [visibleEnd, setVisibleEnd] =
    useState(null);

  const [bookings, setBookings] = useState([]);
  const [occupancyBookings, setOccupancyBookings] = useState([]);
  const [beds, setBeds] = useState([]);
  const [isLoadingCalendar, setIsLoadingCalendar] = useState(true);
  const [calendarError, setCalendarError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);

  const [dragRange, setDragRange] =
    useState(null);

  const [bookingDraft, setBookingDraft] =
    useState(null);

  const [bookingMoveDraft, setBookingMoveDraft] = useState(null);
  const [bookingMovePreview, setBookingMovePreview] = useState(null);
  const [bookingMoveNotice, setBookingMoveNotice] = useState("");
  const [bookingMoveError, setBookingMoveError] = useState("");
  const [isSavingBookingMove, setIsSavingBookingMove] = useState(false);

  const [dragScrollDirection, setDragScrollDirection] =
    useState(0);

  const [blockedCell, setBlockedCell] =
    useState(null);

  const dragRangeRef = useRef(null);
  const dragActiveRef = useRef(false);
  const bookingMoveRef = useRef(null);
  const lastXRef = useRef(0);
  const tooltipRef = useRef(null);
  const tooltipAnchorRef = useRef(null);
  const tooltipPointerRef = useRef(null);
  const blockedTimerRef = useRef(null);
  const loadedRangeRef = useRef(null);
  const pendingScrollAdjustRef = useRef(0);
  const backwardExtendPendingRef = useRef(false);
  const initialScrollDoneRef = useRef(false);
  const previousStartDateRef = useRef("");

  useEffect(() => {
    dragRangeRef.current = dragRange;
  }, [dragRange]);

  useEffect(() => {
    return () => {
      if (blockedTimerRef.current) {
        clearTimeout(blockedTimerRef.current);
      }
    };
  }, []);

  /*
   * Calendar window. The From and To filters define
   * the exact rendered range. Without them the window
   * starts at today and ends at the scrollable
   * calendar end.
   */
  const windowStart = startDate || todayString;

  let windowEnd = endDate || calendarEnd;

  if (windowEnd < windowStart) {
    windowEnd = windowStart;
  }

  /*
   * Rendered range start. A lead buffer lets the
   * calendar scroll into dates before the window
   * start without moving the initial view.
   */
  const rangeStart = startDate
    ? windowStart
    : addDays(windowStart, -leadDays) || windowStart;

  /*
   * Generate calendar dates
   */
  const dates = useMemo(() => {
    return generateDates(
      rangeStart,
      windowEnd
    );
  }, [rangeStart, windowEnd]);

  /*
   * One month label spans every day of its month
   */
  const monthGroups = useMemo(() => {
    const groups = [];

    dates.forEach((date) => {
      const key = `${date.getUTCFullYear()}-${date.getUTCMonth()}`;
      const current = groups[groups.length - 1];

      if (current?.key === key) {
        current.count += 1;
        return;
      }

      groups.push({
        key,
        count: 1,
        label: `${date.toLocaleDateString("en-US", {
          month: "long",
          timeZone: "UTC",
        })} (${date.getUTCFullYear()})`,
      });
    });

    return groups;
  }, [dates]);

  /*
   * The From filter anchors the left edge of the
   * visible range; the To filter anchors the right
   * edge. Without this the calendar would keep its
   * previous scroll position when the range shrinks
   * or moves.
   */
  useLayoutEffect(() => {
    const container = calendarRef.current;

    if (!container) {
      return;
    }

    const hadStartDate = previousStartDateRef.current;
    previousStartDateRef.current = startDate;

    if (startDate) {
      container.scrollLeft = 0;
    } else if (hadStartDate) {
      container.scrollLeft = leadDays * DAY_WIDTH;
    }
  }, [startDate, leadDays]);

  useLayoutEffect(() => {
    const container = calendarRef.current;

    if (!container || !endDate) {
      return;
    }

    container.scrollLeft =
      container.scrollWidth;
  }, [endDate]);

  useEffect(() => {
    let isCurrentRequest = true;
    const previous = loadedRangeRef.current;
    const isForwardExtension =
      Boolean(previous?.loaded) &&
      previous.search === search &&
      previous.status === statusFilter &&
      previous.start === rangeStart &&
      windowEnd > previous.end;
    const isBackwardExtension =
      Boolean(previous?.loaded) &&
      previous.search === search &&
      previous.status === statusFilter &&
      previous.end === windowEnd &&
      rangeStart < previous.start;
    const isExtension =
      isForwardExtension || isBackwardExtension;

    const extensionStart = isBackwardExtension
      ? rangeStart
      : addDays(previous?.end, 1);

    const extensionEnd = isBackwardExtension
      ? previous.start
      : addDays(windowEnd, 1);

    const fetchCalendarData = async () => {
      if (!isExtension) {
        setIsLoadingCalendar(true);
        setCalendarError("");
      }
      try {
        const searchParams = search.trim() ? { search: search.trim() } : {};
        const bookingStatusFilter =
          statusFilter && statusFilter !== "ALLOCATED" ? statusFilter : "";
        const bookingParams = {
          ...searchParams,
          ...(bookingStatusFilter ? { status: bookingStatusFilter } : {}),
          /*
           * The end date is inclusive on the calendar, so
           * look one day back to also fetch a booking that
           * ends exactly on the first rendered day.
           */
          overlapStart: `${
            addDays(isExtension ? extensionStart : rangeStart, -1) ||
            (isExtension ? extensionStart : rangeStart)
          }T00:00:00.000Z`,
          overlapEnd: `${
            isExtension ? extensionEnd : addDays(windowEnd, 1)
          }T00:00:00.000Z`,
        };
        const occupancyParams = { ...bookingParams };
        delete occupancyParams.status;
        const bedParams = { ...searchParams };

        if (isExtension) {
          const [bookingRecords, occupancyRecords] = await Promise.all([
            loadAllPages("/api/booking", "page", "limit", bookingParams),
            bookingStatusFilter
              ? loadAllPages("/api/booking", "page", "limit", occupancyParams)
              : null,
          ]);
          if (!isCurrentRequest) return;

          const normalizedBookings = bookingRecords.map(toCalendarBooking);
          const normalizedOccupancy = (occupancyRecords ?? bookingRecords).map(toCalendarBooking);
          setBookings((current) => mergeBookings(current, normalizedBookings));
          setOccupancyBookings((current) => mergeBookings(current, normalizedOccupancy));
        } else {
          const [bedRecords, bookingRecords, occupancyRecords] = await Promise.all([
            loadAllPages("/api/bed", "page", "pageSize", bedParams),
            loadAllPages("/api/booking", "page", "limit", bookingParams),
            bookingStatusFilter
              ? loadAllPages("/api/booking", "page", "limit", occupancyParams)
              : null,
          ]);
          if (!isCurrentRequest) return;

          const normalizedBookings = bookingRecords.map(toCalendarBooking);
          const normalizedOccupancy = occupancyRecords
            ? occupancyRecords.map(toCalendarBooking)
            : normalizedBookings;
          const bedMap = new Map(bedRecords.map((bed) => [bed.id, bed]));
          normalizedBookings.forEach((booking) => {
            if (booking.bed?.id && !bedMap.has(booking.bed.id)) {
              bedMap.set(booking.bed.id, booking.bed);
            }
          });
          setBeds([...bedMap.values()].filter(
            (bed) => bed.isActive !== false,
          ));
          setBookings(normalizedBookings);
          setOccupancyBookings(normalizedOccupancy);
        }

        loadedRangeRef.current = {
          loaded: true,
          search,
          status: statusFilter,
          start: rangeStart,
          end: windowEnd,
        };
      } catch (error) {
        if (isCurrentRequest) {
          setCalendarError(error.message || "Failed to load calendar bookings.");
          if (!isExtension) {
            loadedRangeRef.current = null;
            setBeds([]);
            setBookings([]);
            setOccupancyBookings([]);
          }
        }
      } finally {
        if (isCurrentRequest) setIsLoadingCalendar(false);
      }
    };
    fetchCalendarData();
    return () => {
      isCurrentRequest = false;
    };
  }, [search, statusFilter, rangeStart, windowEnd, reloadKey]);

  /*
   * Blocked days per room: unfiltered occupancy
   * bookings plus fully allocated beds, so filters
   * can never unlock an already occupied or
   * allocated date
   */
  const blockedDays = useMemo(() => {
    const map = new Map();

    if (dates.length === 0) {
      return map;
    }

    const lastIndex = dates.length - 1;

    beds.forEach((bed) => {
      if (
        bed.room?.isBookable !== false &&
        !bed.room?.allocation &&
        String(bed.status).toUpperCase() !== "HOME_LEAVE"
      ) {
        return;
      }

      const days = new Set();

      for (let i = 0; i <= lastIndex; i += 1) {
        days.add(i);
      }

      map.set(bed.id, days);
    });

    occupancyBookings.forEach((booking) => {
      const roomName = booking?.bedId;

      if (
        !roomName ||
        !["CONFIRMED", "IN_HOUSE", "OVERDUE", "HOME_LEAVE"].includes(String(booking.status).toUpperCase()) ||
        !bookingOverlaps(
          rangeStart,
          windowEnd,
          booking
        )
      ) {
        return;
      }

      const start = parseDate(booking.started_at);
      const end = parseDate(booking.ended_at);

      if (!start || !end) return;

      const from = Math.max(
        0,
        dayCount(rangeStart, start)
      );

      const to = Math.min(
        lastIndex,
        dayCount(rangeStart, end)
      );

      if (to < from) return;

      let days = map.get(roomName);

      if (!days) {
        days = new Set();
        map.set(roomName, days);
      }

      for (let i = from; i <= to; i += 1) {
        days.add(i);
      }
    });

    return map;
  }, [beds, occupancyBookings, rangeStart, windowEnd, dates]);

  const isDayBooked = useCallback(
    (roomName, index) => {
      const days =
        blockedDays.get(roomName);

      return days ? days.has(index) : false;
    },
    [blockedDays]
  );

  /*
   * Contiguous free span of a room around
   * a given day index. A selection can never
   * cross an occupied date.
   */
  const getFreeSpan = useCallback(
    (roomName, index) => {
      const days =
        blockedDays.get(roomName);

      const lastIndex = dates.length - 1;

      if (!days || dates.length === 0) {
        return [0, lastIndex];
      }

      let low = index;

      while (low - 1 >= 0 && !days.has(low - 1)) {
        low -= 1;
      }

      let high = index;

      while (
        high + 1 < dates.length &&
        !days.has(high + 1)
      ) {
        high += 1;
      }

      return [low, high];
    },
    [blockedDays, dates]
  );

  const hasBookedDay = useCallback(
    (roomName, from, to) => {
      if (dates.length === 0) {
        return false;
      }

      const low = Math.max(0, Math.min(from, to));
      const high = Math.min(
        dates.length - 1,
        Math.max(from, to)
      );

      for (let i = low; i <= high; i += 1) {
        if (isDayBooked(roomName, i)) {
          return true;
        }
      }

      return false;
    },
    [dates.length, isDayBooked]
  );

  /*
   * Visible date range (changes on scroll/resize)
   */
  const updateVisibleRange = useCallback(() => {
    const container = calendarRef.current;

    if (!container || dates.length === 0) {
      setVisibleStart(null);
      setVisibleEnd(null);
      return;
    }

    const header = container.querySelector(
      ".calendar-room-header"
    );

    const headerWidth =
      header?.getBoundingClientRect().width ||
      64;

    const scrollLeft = container.scrollLeft;
    const containerWidth =
      container.clientWidth;

    const firstIndex = Math.max(
      0,
      Math.floor(scrollLeft / DAY_WIDTH)
    );

    const lastIndex = Math.min(
      dates.length - 1,
      Math.floor(
        (scrollLeft +
          containerWidth -
          headerWidth -
          1) /
          DAY_WIDTH
      )
    );

    setVisibleStart(dates[firstIndex]);
    setVisibleEnd(
      dates[Math.max(firstIndex, lastIndex)]
    );
  }, [dates]);

  /*
   * Extend the calendar range while scrolling: forward
   * into future dates and backward into past dates.
   */
  const handleCalendarScroll = useCallback(() => {
    updateVisibleRange();

    const container = calendarRef.current;

    if (
      !container ||
      dates.length === 0
    ) {
      return;
    }

    if (
      !dragActiveRef.current &&
      !startDate &&
      !backwardExtendPendingRef.current &&
      container.scrollLeft <= RANGE_EXTEND_THRESHOLD
    ) {
      backwardExtendPendingRef.current = true;
      pendingScrollAdjustRef.current +=
        RANGE_EXTEND_DAYS * DAY_WIDTH;
      setLeadDays(
        (current) => current + RANGE_EXTEND_DAYS
      );
    }

    if (endDate) return;

    const maxScroll =
      container.scrollWidth - container.clientWidth;

    if (maxScroll <= 0) return;

    const remaining =
      maxScroll - container.scrollLeft;

    if (remaining > RANGE_EXTEND_THRESHOLD) return;

    setCalendarEnd((current) => {
      const extended = addDays(current, RANGE_EXTEND_DAYS);
      return extended || current;
    });
  }, [dates.length, endDate, startDate, updateVisibleRange]);

  /*
   * Anchor the initial view on the window start once
   * the lead buffer exists. Scrolling left then reveals
   * the buffered past dates.
   */
  useLayoutEffect(() => {
    const container = calendarRef.current;

    if (
      !container ||
      initialScrollDoneRef.current ||
      dates.length === 0
    ) {
      return;
    }

    initialScrollDoneRef.current = true;
    container.scrollLeft = leadDays * DAY_WIDTH;
  }, [dates.length, leadDays]);

  /*
   * Prepending past dates shifts the timeline, so
   * restore scrollLeft to keep the view from jumping.
   */
  useLayoutEffect(() => {
    const container = calendarRef.current;
    const adjust = pendingScrollAdjustRef.current;

    if (!container || !adjust) return;

    pendingScrollAdjustRef.current = 0;
    backwardExtendPendingRef.current = false;
    container.scrollLeft += adjust;
  }, [leadDays]);

  useEffect(() => {
    updateVisibleRange();

    const onResize = () =>
      updateVisibleRange();

    window.addEventListener(
      "resize",
      onResize
    );

    return () =>
      window.removeEventListener(
        "resize",
        onResize
      );
  }, [updateVisibleRange]);

  /*
   * Tooltip anchoring
   *
   * The tooltip is rendered as a fixed overlay
   * outside the scroll container so it is never
   * clipped. It is centered over the cursor
   * horizontally, flips below the booking when
   * there is not enough room above, and is
   * clamped inside the viewport.
   */
  const updateTooltipPosition = useCallback(() => {
    const node = tooltipRef.current;
    const anchor = tooltipAnchorRef.current;

    if (!node || !anchor) return;

    const rect = anchor.getBoundingClientRect();
    const pointerX = tooltipPointerRef.current?.x;
    const anchorBox = {
      top: rect.top,
      bottom: rect.bottom,
      left: pointerX ?? rect.left,
      width: pointerX === undefined ? rect.width : 0,
    };

    setTooltipPosition(
      getTooltipPosition(
        anchorBox,
        node.getBoundingClientRect(),
      ),
    );
  }, []);

  const handleTooltipEnter = useCallback((booking, event) => {
    tooltipAnchorRef.current = event.currentTarget;
    tooltipPointerRef.current = {
      x: event.clientX,
      y: event.clientY,
    };
    setHovered({
      booking,
      anchor: event.currentTarget,
    });
  }, []);

  const handleTooltipMove = useCallback((event) => {
    tooltipPointerRef.current = {
      x: event.clientX,
      y: event.clientY,
    };
    updateTooltipPosition();
  }, [updateTooltipPosition]);

  const handleTooltipLeave = useCallback(() => {
    tooltipPointerRef.current = null;
    setHovered(null);
  }, []);

  useLayoutEffect(() => {
    if (!hovered?.booking) {
      return;
    }

    tooltipAnchorRef.current = hovered.anchor;

    updateTooltipPosition();

    window.addEventListener(
      "scroll",
      updateTooltipPosition,
      true
    );

    window.addEventListener(
      "resize",
      updateTooltipPosition
    );

    return () => {
      window.removeEventListener(
        "scroll",
        updateTooltipPosition,
        true
      );

      window.removeEventListener(
        "resize",
        updateTooltipPosition
      );
    };
  }, [hovered, updateTooltipPosition]);

  /*
   * Filter bookings
   */
  const filteredBookings = useMemo(() => {
    return bookings.filter(
      (booking) =>
        !["CANCELLED", "ARCHIVED"].includes(String(booking.status).toUpperCase()) &&
        bookingOverlaps(
          rangeStart,
          windowEnd,
          booking
        )
    );
  }, [rangeStart, windowEnd, bookings]);

  /*
   * Home leave blocks the whole bed row for the resident
   * currently on home leave.
   */
  const homeLeaveBedIds = useMemo(() => {
    return new Set(
      filteredBookings
        .filter(
          (booking) =>
            String(booking.status).toUpperCase() === "HOME_LEAVE"
        )
        .map((booking) => booking.bedId)
    );
  }, [filteredBookings]);

  /* Calendar rows follow beds because bookings reserve beds. */
  const locations = useMemo(() => [...new Map(beds.map((bed) => {
    const location = bed.room?.floor?.location;
    return location?.id ? [location.id, location] : null;
  }).filter(Boolean)).values()].sort((a, b) => a.name.localeCompare(b.name)), [beds]);

  /*
   * Never render every location and floor at once. The
   * calendar always maps the first location and its first
   * floor until another one is picked through the filters.
   */
  const activeLocationId = locations.some((location) => location.id === selectedLocation)
    ? selectedLocation
    : locations[0]?.id ?? "";

  const floors = useMemo(() => [...new Map(beds.map((bed) => {
    const floor = bed.room?.floor;
    return floor?.id && (!activeLocationId || floor.location?.id === activeLocationId)
      ? [floor.id, floor] : null;
  }).filter(Boolean)).values()].sort((a, b) => (a.floorNumber ?? 0) - (b.floorNumber ?? 0)), [beds, activeLocationId]);

  const activeFloorId = floors.some((floor) => floor.id === selectedFloor)
    ? selectedFloor
    : floors[0]?.id ?? "";

  const activeLocationName = locations.find((location) => location.id === activeLocationId)?.name ?? "No location";
  const activeFloorName = floors.find((floor) => floor.id === activeFloorId)?.name ?? "No floor";

  const activeBeds = useMemo(() => beds.filter((bed) =>
    (!activeLocationId || bed.room?.floor?.location?.id === activeLocationId) &&
    (!activeFloorId || bed.room?.floor?.id === activeFloorId) &&
    (statusFilter !== "ALLOCATED" || Boolean(bed.room?.allocation)) &&
    (statusFilter !== "HOME_LEAVE" || homeLeaveBedIds.has(bed.id))
  ).sort((a, b) => {
    const locationOrder = (a.room?.floor?.location?.name ?? "").localeCompare(b.room?.floor?.location?.name ?? "");
    if (locationOrder) return locationOrder;
    const floorOrder = (a.room?.floor?.floorNumber ?? 0) - (b.room?.floor?.floorNumber ?? 0);
    if (floorOrder) return floorOrder;
    return (a.room?.name ?? "").localeCompare(b.room?.name ?? "") || (a.name ?? "").localeCompare(b.name ?? "");
  }), [beds, activeLocationId, activeFloorId, statusFilter, homeLeaveBedIds]);

  /*
   * Calculate booking position
   */
  const getBookingStyle = (booking) => {
    const bookingStart =
      parseDate(booking.started_at);

    const bookingEnd =
      parseDate(booking.ended_at);

    const calendarStart =
      parseDate(rangeStart);

    const calendarEnd =
      parseDate(windowEnd);

    if (
      !bookingStart ||
      !bookingEnd ||
      !calendarStart ||
      !calendarEnd
    ) {
      return {
        left: 0,
        width: DAY_WIDTH,
      };
    }

    /*
     * Clamp booking to calendar window. The end date
     * is the last booked day, so it is inclusive.
     */
    const effectiveStart =
      bookingStart < calendarStart
        ? calendarStart
        : bookingStart;

    const effectiveEnd =
      bookingEnd > calendarEnd
        ? calendarEnd
        : bookingEnd;

    const left =
      dayCount(
        rangeStart,
        effectiveStart
      ) * DAY_WIDTH;

    const width = Math.max(
      (dayCount(
        effectiveStart,
        effectiveEnd
      ) + 1) * DAY_WIDTH,
      DAY_WIDTH
    );

    return {
      left,
      width,
    };
  };

  const hasActiveFilters = Boolean(
      search.trim() || selectedLocation || selectedFloor || statusFilter ||
      startDate ||
      endDate
  );

  const clearFilters = () => {
    setSearch("");
    setSelectedLocation("");
    setSelectedFloor("");
    setStatusFilter("");
    setStartDate("");
    setEndDate("");
    setLeadDays(INITIAL_LEAD_DAYS);

    pendingScrollAdjustRef.current = 0;
    backwardExtendPendingRef.current = false;

    const container = calendarRef.current;
    if (container) {
      container.scrollLeft =
        INITIAL_LEAD_DAYS * DAY_WIDTH;
    }
  };

  /*
   * Cell drag-to-book selection
   */
  const flashBlockedCell = (roomName, index) => {
    if (blockedTimerRef.current) {
      clearTimeout(blockedTimerRef.current);
    }

    setBlockedCell({ room: roomName, index });

    blockedTimerRef.current =
      setTimeout(() => {
        blockedTimerRef.current = null;
        setBlockedCell(null);
      }, BLOCKED_FLASH_MS);
  };

  const handleCellMouseDown = (
    roomName,
    index,
    event
  ) => {
    if (!canCreateBooking) return;

    if (event.button !== 0) return;

    event.preventDefault();

    setHovered(null);

    /*
     * Occupied dates cannot be selected
     */
    if (isDayBooked(roomName, index)) {
      flashBlockedCell(roomName, index);
      return;
    }

    dragActiveRef.current = true;

    setDragRange({
      start: { room: roomName, index },
      end: { room: roomName, index },
    });
  };

  const updateDragEndIndex = useCallback(
    (clientX) => {
      const container = calendarRef.current;

      if (!container || !dragActiveRef.current) {
        return;
      }

      const header = container.querySelector(
        ".calendar-room-header"
      );

      const headerWidth =
        header?.getBoundingClientRect().width ||
        64;

      const rect = container.getBoundingClientRect();

      const rawIndex = Math.floor(
        (container.scrollLeft +
          clientX -
          rect.left -
          headerWidth) /
          DAY_WIDTH
      );

      const index = Math.max(
        0,
        Math.min(dates.length - 1, rawIndex)
      );

      setDragRange((prev) => {
        if (!prev) return prev;

        const roomName = prev.start.room;
        const anchor = prev.start.index;

        if (isDayBooked(roomName, anchor)) {
          return prev;
        }

        /*
         * Keep the selection inside the free
         * span so it never overlaps a booking
         */
        const [low, high] = getFreeSpan(
          roomName,
          anchor
        );

        return {
          ...prev,
          end: {
            ...prev.end,
            index: Math.min(
              high,
              Math.max(low, index)
            ),
          },
        };
      });
    },
    [dates, getFreeSpan, isDayBooked]
  );

  const handleWindowMouseMove = useCallback(
    (event) => {
      if (bookingMoveRef.current) {
        const move = bookingMoveRef.current;
        const target = document.elementFromPoint(event.clientX, event.clientY);
        const row = target?.closest("[data-bed-id]");
        if (row) move.destinationBedId = row.dataset.bedId;
        move.dayOffset = Math.round((event.clientX - move.startX) / DAY_WIDTH);
        const preview = clampMovePreview(
          calendarRef.current,
          event.clientX - move.grabOffsetX,
          event.clientY - move.grabOffsetY,
          move.width
        );
        setBookingMovePreview((previous) => previous
          ? {
              ...previous,
              ...preview,
            }
          : previous);
        return;
      }
      if (!dragActiveRef.current) return;

      lastXRef.current = event.clientX;

      updateDragEndIndex(event.clientX);

      const container = calendarRef.current;

      if (!container) return;

      const rect = container.getBoundingClientRect();

      const clientX = event.clientX;

      let direction = 0;

      if (clientX > rect.right - DRAG_EDGE) {
        direction = 1;
      } else if (clientX < rect.left + DRAG_EDGE) {
        direction = -1;
      }

      setDragScrollDirection(direction);
    },
    [updateDragEndIndex]
  );

  const isCellSelected = (
    roomName,
    index
  ) => {
    const range = dragRange;

    if (!range) return false;

    if (roomName !== range.start.room) {
      return false;
    }

    const minIndex = Math.min(
      range.start.index,
      range.end.index
    );

    const maxIndex = Math.max(
      range.start.index,
      range.end.index
    );

    return (
      index >= minIndex &&
      index <= maxIndex
    );
  };

  const endDrag = useCallback(async () => {
    if (bookingMoveRef.current) {
      const move = bookingMoveRef.current;
      bookingMoveRef.current = null;
      setBookingMovePreview(null);
      setDragScrollDirection(0);
      const destinationBed = activeBeds.find((bed) => bed.id === move.destinationBedId);
      const startedAt = addDays(move.booking.started_at, move.dayOffset);
      const endedAt = addDays(move.booking.ended_at, move.dayOffset);
      if (!destinationBed || !startedAt || !endedAt) return;
      if (destinationBed.id === move.booking.bedId && move.dayOffset === 0) return;
      if (destinationBed.room?.allocation) {
        setBookingMoveNotice("This booking can't be moved to this bed because the room is allocated.");
        const index = dayCount(rangeStart, startedAt);
        if (index >= 0 && index < dates.length) flashBlockedCell(destinationBed.id, index);
        return;
      }
      if (destinationBed.room?.isBookable === false) {
        setBookingMoveNotice("This booking can't be moved to this bed because the room is non-bookable.");
        const index = dayCount(rangeStart, startedAt);
        if (index >= 0 && index < dates.length) flashBlockedCell(destinationBed.id, index);
        return;
      }
      if (String(destinationBed.status).toUpperCase() === "HOME_LEAVE") {
        setBookingMoveNotice("This booking can't be moved to this bed because the resident is on home leave.");
        const index = dayCount(rangeStart, startedAt);
        if (index >= 0 && index < dates.length) flashBlockedCell(destinationBed.id, index);
        return;
      }
      setBookingMoveError("");
      setBookingMoveNotice("");
      try {
        const conflicts = await loadAllPages("/api/booking", "page", "limit", {
          bedId: destinationBed.id,
          overlapStart: `${startedAt}T00:00:00.000Z`,
          overlapEnd: `${addDays(endedAt, 1)}T00:00:00.000Z`,
        });
        const conflict = conflicts.find((booking) =>
          booking.id !== move.booking.id &&
          ["CONFIRMED", "IN_HOUSE", "HOME_LEAVE"].includes(String(booking.status).toUpperCase())
        );
        if (conflict) {
          setBookingMoveNotice("This booking can't be moved because the destination bed is already booked for those dates.");
          const conflictDate = conflict.startedAt?.slice(0, 10) ?? conflict.started_at;
          const index = dayCount(rangeStart, conflictDate);
          if (index >= 0 && index < dates.length) flashBlockedCell(destinationBed.id, index);
          return;
        }
      } catch (error) {
        setBookingMoveNotice(error.message || "Could not check the destination bed for conflicts.");
        return;
      }
      setBookingMoveDraft({
        booking: move.booking,
        bed: destinationBed,
        bedId: destinationBed.id,
        startedAt,
        endedAt,
      });
      return;
    }
    setDragScrollDirection(0);
    dragActiveRef.current = false;

    const range = dragRangeRef.current;

    dragRangeRef.current = null;
    setDragRange(null);

    if (!range) return;

    const minIndex = Math.min(
      range.start.index,
      range.end.index
    );

    const maxIndex = Math.max(
      range.start.index,
      range.end.index
    );

    const startedAt = dates[minIndex];
    const endedAt = dates[maxIndex];

    if (!startedAt || !endedAt) return;

    /*
     * Last safety net: never open the modal for
     * a range that touches an occupied date
     */
    if (
      hasBookedDay(
        range.start.room,
        minIndex,
        maxIndex
      )
    ) {
      flashBlockedCell(
        range.start.room,
        minIndex
      );
      return;
    }

    setBookingDraft({
      bedId: range.start.room,
      bed: activeBeds.find((bed) => bed.id === range.start.room),
      started_at:
        startedAt.toISOString().slice(0, 10),
      ended_at:
        endedAt.toISOString().slice(0, 10),
    });
  }, [dates, hasBookedDay, activeBeds, rangeStart]);

  const confirmBookingMove = async () => {
    if (!bookingMoveDraft || isSavingBookingMove) return;
    if (bookingMoveDraft.bed?.room?.allocation) {
      setBookingMoveError("This booking can't be moved to this bed because the room is allocated.");
      return;
    }
    if (bookingMoveDraft.bed?.room?.isBookable === false) {
      setBookingMoveError("This booking can't be moved to this bed because the room is non-bookable.");
      return;
    }
    if (String(bookingMoveDraft.bed?.status).toUpperCase() === "HOME_LEAVE") {
      setBookingMoveError("This booking can't be moved to this bed because the resident is on home leave.");
      return;
    }
    setIsSavingBookingMove(true);
    setBookingMoveError("");
    try {
      await apiRequest("/api/booking-approval", {
        method: "POST",
        body: JSON.stringify({
          bookingId: bookingMoveDraft.booking.id,
          type: "CHANGE_DATES",
          reason: "Booking move requested from calendar",
          requestedData: {
            bedId: bookingMoveDraft.bedId,
            startedAt: bookingMoveDraft.startedAt,
            endedAt: bookingMoveDraft.endedAt,
          },
        }),
      });
      setBookingMoveDraft(null);
      setReloadKey((value) => value + 1);
    } catch (error) {
      setBookingMoveError(error.message || "Failed to move booking.");
    } finally {
      setIsSavingBookingMove(false);
    }
  };

  const handleBookingMouseDown = (booking, event) => {
    if (!canCreateBooking || event.button !== 0 || !["CONFIRMED", "IN_HOUSE"].includes(String(booking.status).toUpperCase())) return;
    event.preventDefault();
    event.stopPropagation();
    setHovered(null);
    const rect = event.currentTarget.getBoundingClientRect();
    bookingMoveRef.current = {
      booking,
      startX: event.clientX,
      destinationBedId: booking.bedId,
      dayOffset: 0,
      grabOffsetX: event.clientX - rect.left,
      grabOffsetY: event.clientY - rect.top,
      width: rect.width,
    };
    setBookingMovePreview({
      booking,
      ...clampMovePreview(
        calendarRef.current,
        rect.left,
        rect.top,
        rect.width
      ),
    });
  };

  useEffect(() => {
    window.addEventListener(
      "mouseup",
      endDrag
    );

    window.addEventListener(
      "mousemove",
      handleWindowMouseMove
    );

    return () => {
      window.removeEventListener(
        "mouseup",
        endDrag
      );

      window.removeEventListener(
        "mousemove",
        handleWindowMouseMove
      );
    };
  }, [endDrag, handleWindowMouseMove]);

  /*
   * Auto-scroll while dragging near the edges
   */
  useEffect(() => {
    if (dragScrollDirection === 0) return;

    const container = calendarRef.current;

    if (!container) return;

    let frame = null;

    const step = () => {
      if (!dragActiveRef.current) return;

      container.scrollLeft +=
        dragScrollDirection * SCROLL_SPEED;

      const maxScroll =
        container.scrollWidth - container.clientWidth;

      container.scrollLeft = Math.max(
        0,
        Math.min(container.scrollLeft, maxScroll)
      );

      updateDragEndIndex(lastXRef.current);

      frame = requestAnimationFrame(step);
    };

    frame = requestAnimationFrame(step);

    return () => {
      if (frame) cancelAnimationFrame(frame);
    };
  }, [dragScrollDirection, updateDragEndIndex]);

  const handleCreateBooking = () => {
    setBookingDraft(null);
    setReloadKey((value) => value + 1);
  };

  return (
    <div className={`calendar-view${filtersVisible ? "" : " calendar-view--expanded"}`}>

      <div className="calendar-range">

        <div className="calendar-range__summary">

          <span>
            {visibleStart && visibleEnd
              ? `${formatVisibleDate(visibleStart)} - ${formatVisibleDate(visibleEnd)}`
              : "No dates to display"}
          </span>

          <button
            type="button"
            className="btn btn-neutral calendar-range__toggle"
            aria-expanded={filtersVisible}
            aria-controls="calendar-filters"
            onClick={() => setFiltersVisible((visible) => !visible)}
          >
            <i className={`bi ${filtersVisible ? "bi-eye-slash" : "bi-eye"}`} aria-hidden="true" />
            {filtersVisible ? "Hide filters" : "Show filters"}
          </button>

        </div>

        <div className="calendar-legend">

          {STATUS_ORDER.map((key) => (
            <span
              className="calendar-legend__item"
              key={key}
            >
              <i
                className={`calendar-legend__dot calendar-legend__dot--${key}`}
                aria-hidden="true"
              />

              {STATUS_META[key].label}
            </span>
          ))}

        </div>

      </div>

      {bookingMoveNotice && (
        <p className="error-text" role="alert">{bookingMoveNotice}</p>
      )}

      {/* =========================
          FILTERS
      ========================== */}

      <div id="calendar-filters" hidden={!filtersVisible}>
      <div className="calendar-filters calendar-filters--primary form-actions bookings-toolbar">

        <div className="calendar-filters__search">

          <label className="history-search">
            

            <input
              type="search"
              aria-label="Search rooms, beds, bookings, and residents"
              placeholder="Search room, bed, booking, resident..."
              value={search}
              onChange={(e) =>
                setSearch(e.target.value)
              }
            />
          </label>

        </div>

        <div className="calendar-filters__dates calendar-filters__locations">
          <label className="calendar-date-filter">
            <span>Location</span>
            <select value={activeLocationId} onChange={(event) => {
              setSelectedLocation(event.target.value);
              setSelectedFloor("");
            }}>
              {locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </label>
          <label className="calendar-date-filter">
            <span>Floor</span>
            <select value={activeFloorId} onChange={(event) => setSelectedFloor(event.target.value)}>
              {floors.map((floor) => <option key={floor.id} value={floor.id}>{floor.name}</option>)}
            </select>
          </label>
          <label className="calendar-date-filter">
            <span>Status</span>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">All statuses</option>
              {STATUS_FILTER_OPTIONS.map((status) => (
                <option key={status} value={status}>{statusLabel(status)}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="calendar-filters__dates calendar-filters__range-filters">



          <label className="calendar-date-filter">
            <span>From</span>

            <input
              type="date"
              value={startDate}
              onChange={(e) =>
                setStartDate(e.target.value)
              }
            />
          </label>

          <label className="calendar-date-filter">
            <span>To</span>

            <input
              type="date"
              value={endDate}
              onChange={(e) =>
                setEndDate(e.target.value)
              }
            />
          </label>

          <button
            type="button"
            className="btn btn-neutral"
            disabled={!hasActiveFilters}
            onClick={clearFilters}
          >
            <i
              className="bi bi-x-lg"
              aria-hidden="true"
            />

            Clear
          </button>

          <FlexibleButton
            permission="bookings.import"
            className="btn btn-neutral"
            onClick={() => setIsImportModalOpen(true)}
          >
            <i className="bi bi-upload" aria-hidden="true" />
            Import
          </FlexibleButton>
          

        </div>

       

      </div>
      </div>

      {/* =========================
          CALENDAR
      ========================== */}

      <div className="calendar-stage">

      <div
        className="booking-calendar"
        ref={calendarRef}
        onScroll={handleCalendarScroll}
        style={{
          "--calendar-days-width":
            `${dates.length * DAY_WIDTH}px`,
        }}
      >

        {/* HEADER */}

        <div className="calendar-header">

          <div
            className="calendar-room-header"
            title={`${activeLocationName} · ${activeFloorName}`}
          >
            <span>{activeLocationName}</span>
            <small>{activeFloorName}</small>
          </div>

          <div
            className="calendar-dates"
            style={{
              width:
                dates.length *
                DAY_WIDTH,
            }}
          >
            <div className="calendar-months">
              {monthGroups.map((group) => (
                <div
                  key={group.key}
                  className="calendar-month"
                  style={{
                    width: group.count * DAY_WIDTH,
                  }}
                >
                  <span>{group.label}</span>
                </div>
              ))}
            </div>

            <div className="calendar-days">
              {dates.map((date) => (
                <div
                  key={date.toISOString()}
                  className={`calendar-date ${
                    isWeekend(date)
                      ? "is-weekend"
                      : ""
                  }`}
                  style={{
                    width: DAY_WIDTH,
                  }}
                >
                  <span>
                    {date.toLocaleDateString(
                      "en-US",
                      {
                        weekday: "short",
                        timeZone: "UTC",
                      }
                    )}
                  </span>

                  <strong>
                    {date.getUTCDate()}
                  </strong>
                </div>
              ))}
            </div>
          </div>

        </div>

        {/* BODY */}

        <div className="calendar-body">

          {dates.length === 0 ? (
            <div className="calendar-empty">
              Invalid calendar date range.
            </div>
          ) : isLoadingCalendar ? (
            <div className="calendar-empty" aria-hidden="true" />
          ) : calendarError ? (
            <div className="calendar-empty">{calendarError}</div>
          ) : activeBeds.length === 0 ? (
            <div className="calendar-empty">
              No beds match the current search.
            </div>
          ) : (

            activeBeds.map((bed, bedIndex) => {

              const roomBookings =
                filteredBookings.filter(
                  (booking) =>
                    booking.bedId === bed.id
                );

              const showHomeLeaveRow =
                statusFilter === "" || statusFilter === "HOME_LEAVE";
              const homeLeaveBooking = showHomeLeaveRow
                ? roomBookings.find(
                    (booking) =>
                      String(booking.status).toUpperCase() === "HOME_LEAVE"
                  )
                : null;
              const homeLeaveResident = guestBadgeLabel(
                homeLeaveBooking,
                "Unknown resident"
              );
              const homeLeaveCheckInDate = homeLeaveBooking?.started_at || "";
              const homeLeaveStartDate = homeLeaveBooking?.home_leave_started_at || "";
              const homeLeaveRangeBox = getDateRangeBox(
                homeLeaveCheckInDate,
                homeLeaveStartDate || homeLeaveCheckInDate,
                rangeStart,
                dates.length
              );
              const inHouseHomeLeaveRanges = roomBookings
                .filter(
                  (booking) =>
                    String(booking.status).toUpperCase() === "IN_HOUSE"
                )
                .flatMap((booking) =>
                  (Array.isArray(booking.homeLeaves) ? booking.homeLeaves : [])
                    .flatMap((leave, leaveIndex) => {
                      if (String(leave?.status).toUpperCase() === "CANCELLED") {
                        return [];
                      }

                      const leaveStartDate = leave?.startedAt
                        ? String(leave.startedAt).slice(0, 10)
                        : "";
                      const returnedDate = leave?.returnedAt
                        ? String(leave.returnedAt).slice(0, 10)
                        : "";
                      const box = getDateRangeBox(
                        leaveStartDate,
                        returnedDate,
                        rangeStart,
                        dates.length
                      );

                      if (!box) {
                        return [];
                      }

                      return [{
                        key: leave?.id || `${booking.id}-${leaveIndex}`,
                        box,
                        startDate: leaveStartDate,
                        endDate: returnedDate,
                        resident: guestBadgeLabel(booking, "Unknown resident"),
                      }];
                    })
                );

              const groupName = `${bed.room?.floor?.location?.name ?? "Unassigned location"} · ${bed.room?.floor?.name ?? "Unassigned floor"}`;
              const allocation = bed.room?.allocation;
              const allocationDetails = allocation
                ? [allocation.purpose, allocation.description, allocation.notes].filter(Boolean).join(" · ")
                : "";
              const previousBed = activeBeds[bedIndex - 1];
              const previousGroupName = previousBed
                ? `${previousBed.room?.floor?.location?.name ?? "Unassigned location"} · ${previousBed.room?.floor?.name ?? "Unassigned floor"}`
                : null;
              return (
                <Fragment key={bed.id}>
                {groupName !== previousGroupName && (
                  <div className="calendar-location-heading">
                    <span>{groupName}</span>
                  </div>
                )}
                <div
                  className="calendar-row"
                  data-bed-id={bed.id}
                >

                  <div className="calendar-room">

                    <strong>{bed.room?.name ?? "Room"}</strong>
                    <small>{bed.name}</small>

                 

                  </div>

                  <div
                    className="calendar-timeline"
                    style={{
                      width:
                        dates.length *
                        DAY_WIDTH,
                    }}
                  >

                    {dates.map((date, index) => {
                      const booked = isDayBooked(
                        bed.id,
                        index
                      );

                      return (
                        <div
                          key={date.toISOString()}
                          className={`calendar-grid-cell ${
                            isWeekend(date)
                              ? "is-weekend"
                              : ""
                          } ${
                            booked ? "is-booked" : ""
                          } ${
                            !canCreateBooking
                              ? "is-locked"
                              : ""
                          } ${
                            isCellSelected(
                              bed.id,
                              index
                            )
                              ? "is-selected"
                              : ""
                          } ${
                            blockedCell?.room ===
                              bed.id &&
                            blockedCell?.index ===
                              index
                              ? "is-blocked"
                              : ""
                          }`}
                          style={{
                            width: DAY_WIDTH,
                          }}
                          onMouseDown={(event) =>
                            handleCellMouseDown(
                              bed.id,
                              index,
                              event
                            )
                          }
                        />
                      );
                    })}

                    {/* ALLOCATION */}

                    {allocation && (
                      <div
                        className="booking-block booking-allocated"
                        style={{
                          left: 0,
                          width: dates.length * DAY_WIDTH,
                        }}
                        title={allocationDetails}
                        aria-label={`Allocated: ${allocationDetails}`}
                      >
                        <div className="booking-allocated__label">
                          <div className="booking-block__name">ALLOCATED</div>
                          <div className="booking-block__status">{allocation.purpose}</div>
                        </div>
                      </div>
                    )}

                    {!allocation && bed.room?.isBookable === false && (
                      <div
                        className="booking-block booking-allocated booking-non-bookable"
                        style={{
                          left: 0,
                          width: dates.length * DAY_WIDTH,
                        }}
                        title="Non-bookable bed"
                        aria-label="Non-bookable bed"
                      >
                        <div className="booking-allocated__label">
                          <div className="booking-block__name">NON BOOKABLE</div>
                        </div>
                      </div>
                    )}

                    {/* HOME LEAVE */}

                    {homeLeaveBooking && (
                      <div
                        className="booking-block booking-home-leave"
                        style={{
                          left: 0,
                          width: dates.length * DAY_WIDTH,
                        }}
                        title={`Home leave · ${homeLeaveResident}${homeLeaveCheckInDate ? ` · Checked in ${homeLeaveCheckInDate}` : ""}${homeLeaveStartDate ? ` · Leave started ${homeLeaveStartDate}` : ""}`}
                        aria-label={`Home leave: ${homeLeaveResident}${homeLeaveCheckInDate ? `, checked in ${homeLeaveCheckInDate}` : ""}${homeLeaveStartDate ? `, leave started ${homeLeaveStartDate}` : ""}`}
                        onMouseEnter={(event) =>
                          handleTooltipEnter(
                            homeLeaveBooking,
                            event
                          )
                        }
                        onMouseMove={handleTooltipMove}
                        onMouseLeave={handleTooltipLeave}
                      >
                        <div className="booking-home-leave__label">
                          <div className="booking-block__name">{homeLeaveResident}</div>
                          <div className="booking-block__status">HOME LEAVE</div>
                        </div>
                      </div>
                    )}

                    {homeLeaveBooking && homeLeaveRangeBox && (
                      <div
                        className="calendar-home-leave-marker calendar-home-leave-range calendar-home-leave-range--inside"
                        style={{
                          left: homeLeaveRangeBox.left + 1,
                          width: homeLeaveRangeBox.width - 2,
                        }}
                        title={`In house · ${homeLeaveResident} · ${homeLeaveCheckInDate}${homeLeaveStartDate && homeLeaveStartDate !== homeLeaveCheckInDate ? ` – ${homeLeaveStartDate}` : ""}`}
                      >
                        <div className="calendar-home-leave-range__label">
                          <span>IN HOUSE</span>
                          {shouldShowRangeDate(
                            homeLeaveCheckInDate,
                            homeLeaveStartDate,
                            homeLeaveRangeBox.width
                          ) && (
                            <small>
                              {homeLeaveStartDate && homeLeaveStartDate !== homeLeaveCheckInDate
                                ? `${homeLeaveCheckInDate} - ${homeLeaveStartDate}`
                                : homeLeaveCheckInDate}
                            </small>
                          )}
                        </div>
                      </div>
                    )}

                    {/* BOOKINGS */}

                    {roomBookings
                      .filter((booking) => booking !== homeLeaveBooking)
                      .map(
                      (booking, index) => {

                        const style =
                          getBookingStyle(
                            booking
                          );

                        const statusClass =
                          normalizeStatus(
                            booking?.status
                          );

                        return (
                          <div
                            key={
                              booking.id ||
                              `${bed.id}-${booking.started_at}-${index}`
                            }
                            className={`booking-block booking-${statusClass}${booking.overdueDays ? " booking-block--overdue" : ""}${canCreateBooking && ["CONFIRMED", "IN_HOUSE"].includes(String(booking.status).toUpperCase()) ? " booking-block--movable" : ""}`}
                            onMouseDown={(event) => handleBookingMouseDown(booking, event)}
                            style={{
                              left:
                                style.left,
                              width:
                                style.width,
                            }}
                            onMouseEnter={(event) =>
                              handleTooltipEnter(booking, event)
                            }
                            onMouseMove={handleTooltipMove}
                            onMouseLeave={handleTooltipLeave}
                          >

                            <div className="booking-block__label">
                              <div className="booking-block__name">
                                {guestBadgeLabel(booking)}
                              </div>

                              <div className="booking-block__status">
                                {statusLabel(
                                  booking?.status
                                )}
                              </div>
                            </div>

                          </div>
                        );
                      }
                    )}

                    {inHouseHomeLeaveRanges.map((range) => (
                      <div
                        key={range.key}
                        className="calendar-home-leave-marker calendar-home-leave-range calendar-home-leave-range--home-leave calendar-home-leave-range--inside"
                        style={{
                          left: range.box.left + 1,
                          width: range.box.width - 2,
                        }}
                        title={`Home leave · ${range.resident} · ${range.startDate}${range.endDate && range.endDate !== range.startDate ? ` - ${range.endDate}` : ""}`}
                      >
                        <div className="calendar-home-leave-range__label">
                          <span>HOME LEAVE</span>
                          {shouldShowRangeDate(
                            range.startDate,
                            range.endDate,
                            range.box.width
                          ) && (
                            <small>
                              {range.endDate && range.endDate !== range.startDate
                                ? `${range.startDate} - ${range.endDate}`
                                : range.startDate}
                            </small>
                          )}
                        </div>
                      </div>
                    ))}

                  </div>

                </div>
                </Fragment>
              );
            })
          )}

        </div>

      </div>

      {isLoadingCalendar && dates.length > 0 && (
        <div className="calendar-loading" role="status" aria-live="polite">
          <i className="bi bi-arrow-repeat app-spinner" aria-hidden="true" />
          Loading beds and bookings...
        </div>
      )}

      </div>

      {/*
       * Rendered outside the scroll container so
       * it can never be clipped by the calendar
       */}
      <BookingTooltip
        ref={tooltipRef}
        booking={hovered?.booking}
        position={tooltipPosition}
      />

      {bookingMovePreview && (
        <div
          className={`booking-block booking-${normalizeStatus(bookingMovePreview.booking.status)} booking-block--drag-preview`}
          style={{
            left: `${bookingMovePreview.left}px`,
            top: `${bookingMovePreview.top}px`,
            width: `${bookingMovePreview.width}px`,
          }}
          aria-hidden="true"
        >
          <div className="booking-block__name">{guestBadgeLabel(bookingMovePreview.booking)}</div>
          <div className="booking-block__status">{statusLabel(bookingMovePreview.booking.status)}</div>
        </div>
      )}

      {bookingDraft && (
        <BookingCreateModal
          initialValues={{
            bedId: bookingDraft.bedId,
            startedAt: bookingDraft.started_at,
            endedAt: bookingDraft.ended_at,
          }}
          lockedBed={bookingDraft.bed}
          onClose={() => setBookingDraft(null)}
          onCreated={handleCreateBooking}
        />
      )}
      {isImportModalOpen && (
        <BookingImportModal
          onClose={() => setIsImportModalOpen(false)}
          onImported={() => setReloadKey((value) => value + 1)}
        />
      )}
      {bookingMoveDraft && (
        <div className="modal-overlay" onMouseDown={() => !isSavingBookingMove && setBookingMoveDraft(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="calendar-move-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal__header">
              <h2 className="modal__title" id="calendar-move-title">Confirm booking move</h2>
            </div>
            <div className="modal__form">
              <p>Move {bookingMoveDraft.booking.guest?.name || "this booking"} to {bookingMoveDraft.bed.room?.name} / {bookingMoveDraft.bed.name}?</p>
              <p>{bookingMoveDraft.startedAt} to {bookingMoveDraft.endedAt}</p>
              {bookingMoveError && <p className="error-text" role="alert">{bookingMoveError}</p>}
              <div className="modal__actions">
                <button type="button" className="btn btn-neutral" disabled={isSavingBookingMove} onClick={() => setBookingMoveDraft(null)}>Cancel</button>
                <button type="button" className="btn btn-primary" disabled={isSavingBookingMove} onClick={confirmBookingMove}>{isSavingBookingMove ? "Saving..." : "Send Request"}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
