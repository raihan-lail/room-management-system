import type { Response } from "express";
import {
  BookingStatus,
  Gender,
  HomeLeaveStatus,
  Prisma,
} from "../generated/prisma/client.js";
import * as XLSX from "xlsx";

import { prisma } from "../lib/prisma.js";
import type { AuthRequest } from "../middleware/auth.middleware.js";

import { getActorOrRespond, isGlobalSuperadmin, NO_MATCHING_ID } from "../utils/actor.js";
import {
  DEFAULT_PAGE_SIZE,
  IN_HOUSE_STATUSES,
  MAX_PAGE_SIZE,
  auditBooking,
  createBookingEvent,
  deleteBookingDependents,
  getInitialBookingStatus,
  getSiteBedFilter,
  getSiteBookingFilter,
  getSiteDateRange,
  getSiteResidentFilter,
  parseDate,
  parsePositiveInteger,
  refreshBedStatus,
  sendError,
  validateBookingDates,
  validateResidentBookingDates,
  type BookingTab,
} from "../helpers/booking.helper.js";
import { notifyActor } from "../services/notification.service.js";
import { auditActor } from "../services/audit.service.js";
import { buildBookingCreatedEmail } from "../mails/booking-created.js";
import {
  CHECK_IN_EMAIL_ATTACHMENTS,
  buildCheckInWelcomeEmail,
} from "../mails/check-in-welcome.js";
import { buildCheckOutGoodbyeEmail } from "../mails/check-out-goodbye.js";
import { buildBookingNearEndEmail } from "../mails/booking-near-end.js";
import { sendEmail } from "../services/email.service.js";
import { isEmailEnabled } from "../services/setting.service.js";
import {
  buildComplaintFeedbackUrl,
  buildRatingFeedbackUrl,
  createComplaintFeedbackToken,
  createRatingFeedbackToken,
} from "../services/feedback-token.service.js";
import { formatTimestamp, formatTimestapWithoutHours } from "../helpers/date.helper.js";
import { isValidEmail, normalizeEmail, normalizeHeader, parseBoolean, parseGender, readString } from "../utils/excel.js";

function getResidentPortalUrl(): string | undefined {
  const origin =
    process.env.APP_URL?.trim() ||
    process.env.CORS_ORIGINS?.split(",")[0]?.trim();

  if (!origin) return undefined;

  return `${origin.replace(/\/+$/, "")}/login`;
}

const BOOKING_IMPORT_STATUSES = new Set<BookingStatus>([
  BookingStatus.CONFIRMED,
  BookingStatus.IN_HOUSE,
  BookingStatus.HOME_LEAVE,
  BookingStatus.CHECKED_OUT,
  BookingStatus.CANCELLED,
  BookingStatus.ARCHIVED,
]);

function addOneYear(date: Date): Date {
  const result = new Date(date);
  result.setUTCFullYear(result.getUTCFullYear() + 1);
  return result;
}



function getHistoricalFrontDeskTabFilter(
  tab: string,
  start: Date,
  end: Date,
): Prisma.BookingWhereInput | null {
  const stayedDuringDate: Prisma.BookingWhereInput = {
    checkedInAt: { lt: end },
    OR: [{ checkedOutAt: null }, { checkedOutAt: { gte: start } }],
  };

  switch (tab) {
    case "arrival":
      return {
        OR: [
          { status: BookingStatus.CONFIRMED, startedAt: { gte: start, lt: end } },
          { checkedInAt: { gte: start, lt: end } },
        ],
      };
    case "in-house":
      return {
        AND: [
          stayedDuringDate,
          {
            homeLeaves: {
              none: {
                status: {
                  in: [HomeLeaveStatus.ACTIVE, HomeLeaveStatus.RETURNED],
                },
                startedAt: { lt: end },
                OR: [{ returnedAt: null }, { returnedAt: { gte: start } }],
              },
            },
          },
        ],
      };
    case "near-end": {
      return {
        AND: [stayedDuringDate, { endedAt: { gte: start, lt: end } }],
      };
    }
    case "departure":
      return {
        OR: [
          {
            AND: [stayedDuringDate, { endedAt: { gte: start, lt: end } }],
          },
          { checkedOutAt: { gte: start, lt: end } },
        ],
      };
    case "home-leave":
    case "home_leave":
      return {
        homeLeaves: {
          some: {
            status: { in: [HomeLeaveStatus.ACTIVE, HomeLeaveStatus.RETURNED] },
            startedAt: { lt: end },
            OR: [{ returnedAt: null }, { returnedAt: { gte: start } }],
          },
        },
      };
    default:
      return null;
  }
}

const FRONT_DESK_EXPORT_TABS = [
  { id: "arrival", sheet: "Arrival" },
  { id: "in-house", sheet: "In House" },
  { id: "home_leave", sheet: "Home Leave" },
  { id: "near-end", sheet: "Near End Date" },
  { id: "departure", sheet: "Departure" },
] as const;

function getFrontDeskTabExportFilters(
  tab: string,
  start: Date,
  end: Date,
  history: boolean,
): Prisma.BookingWhereInput[] {
  if (history) {
    const historical = getHistoricalFrontDeskTabFilter(tab, start, end);
    return historical ? [historical] : [];
  }

  switch (tab) {
    case "arrival":
      return [
        { status: BookingStatus.CONFIRMED },
        { startedAt: { gte: start, lt: end } },
      ];
    case "in-house":
      return [{ status: BookingStatus.IN_HOUSE }];
    case "home_leave":
      return [
        { status: BookingStatus.HOME_LEAVE },
        { startedAt: { lt: end } },
        { endedAt: { gte: start } },
      ];
    case "near-end": {
      const todayStart = getSiteDateRange(
        new Date().toISOString().slice(0, 10),
      )!.start;
      const threeDaysLater = new Date(todayStart);
      threeDaysLater.setUTCDate(threeDaysLater.getUTCDate() + 3);
      return [
        { status: { in: IN_HOUSE_STATUSES } },
        { endedAt: { gte: start, lt: threeDaysLater } },
      ];
    }
    case "departure":
      return [
        { status: { in: IN_HOUSE_STATUSES } },
        { endedAt: { lt: end } },
      ];
    default:
      return [];
  }
}

const BOOKING_EXPORT_INCLUDE = {
  resident: {
    select: {
      fullName: true,
      phone: true,
      email: true,
      nationality: true,
      mealType: true,
      gender: true,
      company: true,
      department: true,
      title: true,
    },
  },
  bed: { include: { room: { select: { name: true } } } },
} satisfies Prisma.BookingInclude;

type BookingExportRecord = Prisma.BookingGetPayload<{
  include: typeof BOOKING_EXPORT_INCLUDE;
}>;

const BOOKING_EXPORT_HEADERS = [
  "Booking ID",
  "Room",
  "Bed",
  "Booking Status",
  "Resident Name",
  "Email",
  "Phone",
  "Nationality",
  "Meal Type",
  "Gender",
  "Company",
  "Department",
  "Title",
  "Start Date",
  "End Date",
  "Checked In At",
  "Checked Out At",
];

const BOOKING_EXPORT_COLUMNS = [
  { wch: 20 },
  { wch: 20 },
  { wch: 18 },
  { wch: 18 },
  { wch: 28 },
  { wch: 28 },
  { wch: 18 },
  { wch: 20 },
  { wch: 14 },
  { wch: 12 },
  { wch: 24 },
  { wch: 20 },
  { wch: 20 },
  { wch: 14 },
  { wch: 14 },
  { wch: 22 },
  { wch: 22 },
];

function buildBookingExportRows(bookings: BookingExportRecord[]) {
  return bookings.map((booking) => ({
    "Booking ID": booking.bookingNumber,
    Room: booking.bed.room.name,
    Bed: booking.bed.name,
    "Booking Status": booking.status,
    "Resident Name": booking.resident.fullName,
    Email: booking.resident.email ?? "",
    Phone: booking.resident.phone,
    Nationality: booking.resident.nationality ?? "",
    "Meal Type": booking.resident.mealType,
    Gender: booking.resident.gender,
    Company: booking.resident.company ?? "",
    Department: booking.resident.department,
    Title: booking.resident.title ?? "",
    "Start Date": formatTimestapWithoutHours(booking.startedAt),
    "End Date": formatTimestapWithoutHours(booking.endedAt),
    "Checked In At": formatTimestamp(booking.checkedInAt),
    "Checked Out At": formatTimestamp(booking.checkedOutAt),
  }));
}

function appendBookingExportSheet(
  workbook: XLSX.WorkBook,
  sheetName: string,
  bookings: BookingExportRecord[],
): void {
  const worksheet = XLSX.utils.json_to_sheet(buildBookingExportRows(bookings), {
    header: BOOKING_EXPORT_HEADERS,
  });
  worksheet["!cols"] = BOOKING_EXPORT_COLUMNS;
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
}

const BOOKING_SORT_KEYS = new Set([
  "booking_id",
  "room",
  "bed",
  "guest",
  "gender",
  "country",
  "company",
  "department",
  "meal_type",
  "booked_at",
  "started_at",
  "ended_at",
  "duration",
  "status",
  "notes",
]);

function getBookingOrderBy(
  sortBy: string,
  sortOrder: Prisma.SortOrder,
): Prisma.BookingOrderByWithRelationInput[] | null {
  const tieBreaker: Prisma.BookingOrderByWithRelationInput = { id: "asc" };

  switch (sortBy) {
    case "booking_id":
      return [{ id: sortOrder }];
    case "room":
      return [{ bed: { room: { name: sortOrder } } }, tieBreaker];
    case "bed":
      return [{ bed: { name: sortOrder } }, tieBreaker];
    case "guest":
      return [{ resident: { fullName: sortOrder } }, tieBreaker];
    case "gender":
      return [{ resident: { gender: sortOrder } }, tieBreaker];
    case "country":
      return [{ resident: { nationality: sortOrder } }, tieBreaker];
    case "company":
      return [{ resident: { company: sortOrder } }, tieBreaker];
    case "meal_type":
      return [{ resident: { mealType: sortOrder } }, tieBreaker];
    case "booked_at":
      return [{ createdAt: sortOrder }, tieBreaker];
    case "started_at":
      return [{ startedAt: sortOrder }, tieBreaker];
    case "ended_at":
      return [{ endedAt: sortOrder }, tieBreaker];
    case "status":
      return [{ status: sortOrder }, tieBreaker];
    case "notes":
      return [{ notes: sortOrder }, tieBreaker];
    default:
      return null;
  }
}

function bookingDurationInDays(booking: {
  startedAt: Date;
  endedAt: Date;
}): number {
  const start = Date.UTC(
    booking.startedAt.getUTCFullYear(),
    booking.startedAt.getUTCMonth(),
    booking.startedAt.getUTCDate(),
  );
  const end = Date.UTC(
    booking.endedAt.getUTCFullYear(),
    booking.endedAt.getUTCMonth(),
    booking.endedAt.getUTCDate(),
  );

  return Math.round((end - start) / 86400000);
}

export async function listBookings(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const page = parsePositiveInteger(req.query.page, 1);
    const limit = parsePositiveInteger(
      req.query.limit,
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE
    );

    const skip = (page - 1) * limit;
    const tab = req.query.tab;
    const search =
      typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";
    const locationId =
      typeof req.query.locationId === "string"
        ? req.query.locationId.trim()
        : "";
    const floorId =
      typeof req.query.floorId === "string" ? req.query.floorId.trim() : "";

    const sortBy =
      typeof req.query.sortBy === "string" ? req.query.sortBy.trim() : "";
    const sortOrderParam =
      typeof req.query.sortOrder === "string"
        ? req.query.sortOrder.trim()
        : "";

    if (sortBy && !BOOKING_SORT_KEYS.has(sortBy)) {
      sendError(res, 400, "Invalid sort field.");
      return;
    }

    if (
      sortOrderParam &&
      sortOrderParam !== "asc" &&
      sortOrderParam !== "desc"
    ) {
      sendError(res, 400, "Invalid sort order.");
      return;
    }

    const sortOrder: Prisma.SortOrder =
      sortOrderParam === "desc" ? "desc" : "asc";
    const sortOrderBy =
      sortBy && sortBy !== "duration"
        ? getBookingOrderBy(sortBy, sortOrder)
        : null;

    const where: Prisma.BookingWhereInput = {
      AND: [getSiteBookingFilter(actor)],
    };

    if (tab !== undefined) {
      if (
        typeof tab !== "string" ||
        ![
          "arrival",
          "in-house",
          "near-end",
          "departure",
          "home-leave",
        ].includes(tab)
      ) {
        sendError(res, 400, "Invalid booking tab.");
        return;
      }

      const startDateParam =
        typeof req.query.startDate === "string" ? req.query.startDate : "";
      const endDateParam =
        typeof req.query.endDate === "string" ? req.query.endDate : "";
      const dateParam =
        typeof req.query.date === "string" ? req.query.date : "";

      let start: Date;
      let end: Date;

      if (startDateParam || endDateParam) {
        const startRange = startDateParam
          ? getSiteDateRange(startDateParam)
          : null;
        const endRange = endDateParam
          ? getSiteDateRange(endDateParam)
          : null;

        if (!startRange || !endRange || startRange.start > endRange.start) {
          sendError(res, 400, "Invalid date range. Use YYYY-MM-DD and ensure start is on or before end.");
          return;
        }

        start = startRange.start;
        end = endRange.end;
      } else {
        const todayString = dateParam || new Date().toISOString().slice(0, 10);
        const today = getSiteDateRange(todayString);

        if (!today) {
          sendError(res, 400, "Invalid date. Use YYYY-MM-DD.");
          return;
        }

        start = today.start;
        end = today.end;
      }

      switch (tab as BookingTab) {
        case "arrival":
          if (req.query.history === "true") {
            where.AND = [
              getSiteBookingFilter(actor),
              getHistoricalFrontDeskTabFilter("arrival", start, end)!,
            ];
          } else {
            where.status = BookingStatus.CONFIRMED;
            where.startedAt = { gte: start, lt: end };
          }
          break;

        case "in-house":
          if (req.query.history === "true") {
            where.AND = [
              getSiteBookingFilter(actor),
              getHistoricalFrontDeskTabFilter("in-house", start, end)!,
            ];
          } else {
            where.status = BookingStatus.IN_HOUSE;
          }
          break;

        case "home-leave":
          where.status = BookingStatus.HOME_LEAVE;
          where.startedAt = { lt: end };
          where.endedAt = { gte: start };
          break;

        case "near-end": {
          if (req.query.history === "true") {
            where.AND = [
              getSiteBookingFilter(actor),
              getHistoricalFrontDeskTabFilter("near-end", start, end)!,
            ];
          } else {
            const todayStart = getSiteDateRange(
              new Date().toISOString().slice(0, 10),
            )!.start;
            const threeDaysLater = new Date(todayStart);
            threeDaysLater.setUTCDate(threeDaysLater.getUTCDate() + 3);

            where.status = { in: IN_HOUSE_STATUSES };
            where.endedAt = { gte: start, lt: threeDaysLater };
          }
          break;
        }

        case "departure":
          if (req.query.history === "true") {
            where.AND = [
              getSiteBookingFilter(actor),
              getHistoricalFrontDeskTabFilter("departure", start, end)!,
            ];
          } else {
            where.status = { in: IN_HOUSE_STATUSES };
            where.endedAt = { lt: end };
          }
          break;
      }
    }

    if (req.query.status !== undefined) {
      const requestedStatus = req.query.status;

      if (
        typeof requestedStatus !== "string" ||
        !Object.values(BookingStatus).includes(
          requestedStatus as BookingStatus
        )
      ) {
        sendError(res, 400, "Invalid booking status.");
        return;
      }

      if (requestedStatus === BookingStatus.OVERDUE) {
        const todayStart = getSiteDateRange(new Date().toISOString().slice(0, 10))!.start;
        const existingAnd = where.AND;
        where.AND = [
          ...(Array.isArray(existingAnd)
            ? existingAnd
            : existingAnd
              ? [existingAnd]
              : []),
          {
            status: { in: [BookingStatus.IN_HOUSE, BookingStatus.OVERDUE] },
            endedAt: { lt: todayStart },
            checkedOutAt: null,
          },
        ];
      } else {
        where.status = requestedStatus as BookingStatus;
      }
    }

    if (req.query.startedAtFrom || req.query.startedAtTo) {
      const from = req.query.startedAtFrom
        ? parseDate(req.query.startedAtFrom)
        : null;
      const to = req.query.startedAtTo
        ? parseDate(req.query.startedAtTo)
        : null;

      if (
        (req.query.startedAtFrom && !from) ||
        (req.query.startedAtTo && !to)
      ) {
        sendError(res, 400, "Invalid startedAt filter.");
        return;
      }

      where.startedAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }

    if (req.query.endedAtFrom || req.query.endedAtTo) {
      const from = req.query.endedAtFrom
        ? parseDate(req.query.endedAtFrom)
        : null;
      const to = req.query.endedAtTo
        ? parseDate(req.query.endedAtTo)
        : null;

      if (
        (req.query.endedAtFrom && !from) ||
        (req.query.endedAtTo && !to)
      ) {
        sendError(res, 400, "Invalid endedAt filter.");
        return;
      }

      where.endedAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }

    if (req.query.overlapStart !== undefined || req.query.overlapEnd !== undefined) {
      const overlapStart = parseDate(req.query.overlapStart);
      const overlapEnd = parseDate(req.query.overlapEnd);
      if (!overlapStart || !overlapEnd || overlapStart >= overlapEnd) {
        sendError(res, 400, "Valid overlapStart and overlapEnd dates are required.");
        return;
      }
      where.startedAt = { lt: overlapEnd };
      where.OR = [
        { endedAt: { gt: overlapStart } },
        { checkedOutAt: { gte: overlapStart } },
        {
          status: { in: [BookingStatus.IN_HOUSE, BookingStatus.HOME_LEAVE] },
          checkedOutAt: null,
          endedAt: { lte: new Date() },
        },
      ];
    }

    if (req.query.residentId) {
      if (typeof req.query.residentId !== "string") {
        sendError(res, 400, "Invalid residentId.");
        return;
      }

      where.residentId = req.query.residentId;
    }

    if (req.query.bedId) {
      if (typeof req.query.bedId !== "string") {
        sendError(res, 400, "Invalid bedId.");
        return;
      }

      where.bedId = req.query.bedId;
    }

    if (search) {
      where.AND = [
        getSiteBookingFilter(actor),
        {
          OR: [
            {
              bookingNumber: {
                contains: search,
                mode: "insensitive",
              },
            },
            {
              resident: {
                fullName: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              resident: {
                phone: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              resident: {
                email: { contains: search, mode: "insensitive" },
              },
            },
            {
              bed: {
                name: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              bed: {
                room: {
                  name: {
                    contains: search,
                    mode: "insensitive",
                  },
                },
              },
            },
          ],
        },
      ];
    }

    if (locationId || floorId) {
      where.bed = {
        room: {
          floor: {
            ...(floorId ? { id: floorId } : {}),
            ...(locationId ? { locationId } : {}),
          },
        },
      };
    }

    if (req.query.idsOnly === "true") {
      const bookings = await prisma.booking.findMany({
        where,
        select: { id: true },
      });

      res.status(200).json({ ids: bookings.map((booking) => booking.id) });
      return;
    }

    const bookingInclude: Prisma.BookingInclude = {
      resident: {
        select: {
          id: true,
          fullName: true,
          phone: true,
          gender: true,
          nationality: true,
          mealType: true,
          company: true,
          department: true,
          title: true,
          email: true,
        },
      },
      bed: {
        include: {
          room: {
            include: {
              floor: {
                include: {
                  location: {
                    include: {
                      site: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
      homeLeaves: {
        orderBy: { startedAt: "desc" },
      },
    };

    /*
     * Duration is a computed value, so Prisma cannot order by
     * it directly. Fetch only the dates, sort the full filtered
     * set, then load the requested page in the sorted order.
     */
    if (sortBy === "duration") {
      const durationRows = await prisma.booking.findMany({
        where,
        select: {
          id: true,
          startedAt: true,
          endedAt: true,
        },
      });
      const direction = sortOrder === "asc" ? 1 : -1;

      durationRows.sort((a, b) => {
        const difference =
          bookingDurationInDays(a) - bookingDurationInDays(b);

        if (difference !== 0) return difference * direction;
        return a.id.localeCompare(b.id);
      });

      const total = durationRows.length;
      const pageIds = durationRows
        .slice(skip, skip + limit)
        .map((row) => row.id);
      const pageBookings = pageIds.length
        ? await prisma.booking.findMany({
            where: { id: { in: pageIds } },
            include: bookingInclude,
          })
        : [];
      const bookingById = new Map(
        pageBookings.map((booking) => [booking.id, booking]),
      );
      const bookings = pageIds.flatMap((id) => {
        const booking = bookingById.get(id);
        return booking ? [booking] : [];
      });

      res.status(200).json({
        data: bookings,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      });
      return;
    }

    const [total, bookings] = await prisma.$transaction([
      prisma.booking.count({ where }),
      prisma.booking.findMany({
        where,
        skip,
        take: limit,
        orderBy: sortOrderBy ?? [
          { startedAt: "asc" },
          { createdAt: "desc" },
        ],
        include: bookingInclude,
      }),
    ]);

    res.status(200).json({
      data: bookings,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("List bookings error:", error);
    sendError(res, 500, "Failed to retrieve bookings.");
  }
}

export async function exportBookingsToExcel(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const getParam = (...names: string[]) => {
      for (const name of names) {
        const value = req.query[name];
        if (typeof value === "string" && value.trim()) return value.trim();
      }
      return "";
    };

    const dateRange = (fromValue: string, toValue: string) => {
      const fromIsDay = /^\d{4}-\d{2}-\d{2}$/.test(fromValue);
      const toIsDay = /^\d{4}-\d{2}-\d{2}$/.test(toValue);
      const fromRange = fromIsDay
        ? getSiteDateRange(fromValue)
        : null;
      const toRange = toIsDay
        ? getSiteDateRange(toValue)
        : null;
      const from = fromValue
        ? (fromRange?.start ?? (fromIsDay ? null : parseDate(fromValue)))
        : null;
      const to = toValue
        ? (toRange?.end ?? (toIsDay ? null : parseDate(toValue)))
        : null;
      if ((fromValue && !from) || (toValue && !to)) return null;
      return {
        ...(from ? { gte: from } : {}),
        ...(to ? (toRange ? { lt: to } : { lte: to }) : {}),
      };
    };

    const requestedSiteId = getParam("siteId", "site_id");
    if (requestedSiteId && !isGlobalSuperadmin(actor) && requestedSiteId !== actor.siteId) {
      sendError(res, 403, "You cannot export bookings from another site.");
      return;
    }

    const bookedAtExact = getParam("bookedAt", "booked_at", "bookedDate");
    const bookedAtFrom = getParam("bookedAtFrom", "booked_at_from", "createdAtFrom") || bookedAtExact;
    const bookedAtTo = getParam("bookedAtTo", "booked_at_to", "createdAtTo") || bookedAtExact;
    const startedAtExact = getParam("startedAt", "started_at", "startedDate");
    const startedAtFrom = getParam("startedAtFrom", "started_at_from") || startedAtExact;
    const startedAtTo = getParam("startedAtTo", "started_at_to") || startedAtExact;
    const checkedInAt = getParam("checkedInAt", "checked_in_at", "checkInDate");
    const checkedOutAt = getParam("checkedOutAt", "checked_out_at", "checkOutDate");
    const bookedAtFilter = dateRange(bookedAtFrom, bookedAtTo);
    const startedAtFilter = dateRange(startedAtFrom, startedAtTo);
    const checkedInAtFilter = dateRange(checkedInAt, checkedInAt);
    const checkedOutAtFilter = dateRange(checkedOutAt, checkedOutAt);
    if (
      bookedAtFilter === null ||
      startedAtFilter === null ||
      checkedInAtFilter === null ||
      checkedOutAtFilter === null
    ) {
      sendError(res, 400, "Invalid date filter. Use YYYY-MM-DD or a valid date-time.");
      return;
    }

    const genderInput = getParam("gender").toUpperCase();
    if (genderInput && !Object.values(Gender).includes(genderInput as Gender)) {
      sendError(res, 400, "Invalid gender filter.");
      return;
    }
    const statusInput = getParam("status")
      .split(",")
      .map((status) => status.trim().toUpperCase())
      .filter(Boolean);
    if (statusInput.some((status) => !Object.values(BookingStatus).includes(status as BookingStatus))) {
      sendError(res, 400, "Invalid booking status filter.");
      return;
    }
    const selectedStatuses = statusInput.filter((status) => status !== BookingStatus.OVERDUE);
    const overdueDateRange = getSiteDateRange(new Date().toISOString().slice(0, 10));
    const statusFilter: Prisma.BookingWhereInput | null = statusInput.includes(BookingStatus.OVERDUE)
      ? {
          OR: [
            ...(selectedStatuses.length ? [{ status: { in: selectedStatuses as BookingStatus[] } }] : []),
            {
              status: { in: [BookingStatus.IN_HOUSE, BookingStatus.OVERDUE] },
              endedAt: { lt: overdueDateRange!.start },
              checkedOutAt: null,
            },
          ],
        }
      : selectedStatuses.length
        ? { status: { in: selectedStatuses as BookingStatus[] } }
        : null;

    const residentFilters: Prisma.ResidentWhereInput = {};
    const residentName = getParam("residentName", "resident_name", "name");
    const nationality = getParam("country", "nationality");
    const company = getParam("company");
    const title = getParam("title");
    const mealType = getParam("mealType", "meal_type");
    const department = getParam("department");
    if (residentName) residentFilters.fullName = { contains: residentName, mode: "insensitive" };
    if (nationality) residentFilters.nationality = { contains: nationality, mode: "insensitive" };
    if (company) residentFilters.company = { contains: company, mode: "insensitive" };
    if (title) residentFilters.title = { contains: title, mode: "insensitive" };
    if (mealType) residentFilters.mealType = { contains: mealType, mode: "insensitive" };
    if (department) residentFilters.department = { contains: department, mode: "insensitive" };
    if (genderInput) residentFilters.gender = genderInput as Gender;

    const roomName = getParam("roomName", "room_name", "room");
    const bedName = getParam("bedName", "bed_name", "bed");
    const bedFilters: Prisma.BedWhereInput = {};
    if (roomName) bedFilters.room = { name: { contains: roomName, mode: "insensitive" } };
    if (bedName) bedFilters.name = { contains: bedName, mode: "insensitive" };

    const search = getParam("search");
    const frontdeskTab = getParam("frontdeskTab");
    const frontdeskDate = getParam("date");
    const frontdeskStartDate = getParam("startDate");
    const frontdeskEndDate = getParam("endDate");

    let frontdeskRange: { start: Date; end: Date } | null = null;

    if (frontdeskStartDate || frontdeskEndDate) {
      const startRange = frontdeskStartDate
        ? getSiteDateRange(frontdeskStartDate)
        : null;
      const endRange = frontdeskEndDate
        ? getSiteDateRange(frontdeskEndDate)
        : null;

      if (!startRange || !endRange || startRange.start > endRange.start) {
        sendError(res, 400, "Invalid frontdesk date range. Use YYYY-MM-DD and ensure start is on or before end.");
        return;
      }

      frontdeskRange = { start: startRange.start, end: endRange.end };
    } else if (frontdeskDate) {
      frontdeskRange = getSiteDateRange(frontdeskDate);
    }

    if (frontdeskTab && !["arrival", "in-house", "home_leave", "near-end", "departure"].includes(frontdeskTab)) {
      sendError(res, 400, "Invalid frontdesk tab.");
      return;
    }
    if (frontdeskDate && !frontdeskRange) {
      sendError(res, 400, "Invalid frontdesk date. Use YYYY-MM-DD.");
      return;
    }
    const tabFilters: Prisma.BookingWhereInput[] = [];
    if (frontdeskTab && frontdeskRange) {
      tabFilters.push(
        ...getFrontDeskTabExportFilters(
          frontdeskTab,
          frontdeskRange.start,
          frontdeskRange.end,
          req.query.frontdeskHistory === "true",
        ),
      );
    }
    const siteFilter: Prisma.BookingWhereInput = requestedSiteId
      ? {
          bed: {
            room: {
              floor: {
                location: {
                  siteId: requestedSiteId,
                },
              },
            },
          },
        }
      : {};
    const searchFilter: Prisma.BookingWhereInput | null = search
      ? {
          OR: [
            {
              resident: {
                fullName: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              resident: {
                nationality: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              resident: {
                company: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              resident: {
                title: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              bed: {
                name: {
                  contains: search,
                  mode: "insensitive",
                },
              },
            },
            {
              bed: {
                room: {
                  name: {
                    contains: search,
                    mode: "insensitive",
                  },
                },
              },
            },
          ],
        }
      : null;

    const andFilters: Prisma.BookingWhereInput[] = [
      getSiteBookingFilter(actor),
      ...tabFilters,
      siteFilter,
      ...(bookedAtFilter ? [{ createdAt: bookedAtFilter }] : []),
      ...(startedAtFilter ? [{ startedAt: startedAtFilter }] : []),
      ...(checkedInAtFilter ? [{ checkedInAt: checkedInAtFilter }] : []),
      ...(checkedOutAtFilter ? [{ checkedOutAt: checkedOutAtFilter }] : []),
      ...(statusFilter ? [statusFilter] : []),
      ...(Object.keys(residentFilters).length
        ? [{ resident: residentFilters }]
        : []),
      ...(Object.keys(bedFilters).length ? [{ bed: bedFilters }] : []),
      ...(searchFilter ? [searchFilter] : []),
    ];

    const bookings = await prisma.booking.findMany({
      where: { AND: andFilters },
      include: BOOKING_EXPORT_INCLUDE,
      orderBy: [{ createdAt: "desc" }, { startedAt: "asc" }],
    });

    if (bookings.length === 0) {
      sendError(res, 400, "No bookings match the selected filters. Nothing to export.");
      return;
    }

    const workbook = XLSX.utils.book_new();
    appendBookingExportSheet(workbook, "Bookings", bookings);
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    const filename = `bookings-${new Date().toISOString().slice(0, 10)}.xlsx`;

    await notifyActor(req, {
      title: "Booking data export successfully",
      message: `${bookings.length} bookings exported successfully`,
      type: "SUCCESS",
    });
    await auditActor(req, actor, {
      action: "Export",
      resource: "booking",
      description: `Exported ${bookings.length} bookings to an Excel file.`,
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");

    res.status(200).send(buffer);
  } catch (error) {
    console.error("Export bookings error:", error);

    if (res.headersSent) return;

    sendError(res, 500, "Failed to export bookings.");
  }
}

export async function exportFrontDeskToExcel(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const getParam = (name: string) =>
      typeof req.query[name] === "string"
        ? (req.query[name] as string).trim()
        : "";

    const today = new Date().toISOString().slice(0, 10);
    const dateParam = getParam("date");
    const startValue = getParam("startDate") || dateParam || today;
    const endValue = getParam("endDate") || dateParam || today;
    const startRange = getSiteDateRange(startValue);
    const endRange = getSiteDateRange(endValue);

    if (!startRange || !endRange || startRange.start > endRange.start) {
      sendError(res, 400, "Invalid frontdesk date range. Use YYYY-MM-DD and ensure start is on or before end.");
      return;
    }

    const history = req.query.frontdeskHistory === "true";
    const tabs = await Promise.all(
      FRONT_DESK_EXPORT_TABS.map(async (tab) => ({
        ...tab,
        bookings: await prisma.booking.findMany({
          where: {
            AND: [
              getSiteBookingFilter(actor),
              ...getFrontDeskTabExportFilters(
                tab.id,
                startRange.start,
                endRange.end,
                history,
              ),
            ],
          },
          include: BOOKING_EXPORT_INCLUDE,
          orderBy: [{ createdAt: "desc" }, { startedAt: "asc" }],
        }),
      })),
    );

    const total = tabs.reduce((sum, tab) => sum + tab.bookings.length, 0);
    if (total === 0) {
      sendError(res, 400, "No front desk data matches the selected date. Nothing to export.");
      return;
    }

    const workbook = XLSX.utils.book_new();
    tabs.forEach((tab) => {
      appendBookingExportSheet(workbook, tab.sheet, tab.bookings);
    });

    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    const rangeLabel = startValue === endValue
      ? startValue
      : `${startValue}-to-${endValue}`;
    const filename = `frontdesk-${rangeLabel}.xlsx`;

    await notifyActor(req, {
      title: "Front desk data export successfully",
      message: `${total} records exported across ${tabs.length} tabs`,
      type: "SUCCESS",
    });
    await auditActor(req, actor, {
      action: "Export",
      resource: "booking",
      description: `Exported ${total} front desk records across ${tabs.length} tabs for ${rangeLabel}.`,
    });

    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");

    res.status(200).send(buffer);
  } catch (error) {
    console.error("Export front desk error:", error);

    if (res.headersSent) return;

    sendError(res, 500, "Failed to export front desk data.");
  }
}

export async function exportDailyCheckInOutToExcel(req: AuthRequest, res: Response): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const date = typeof req.query.date === "string" ? req.query.date : "";
    const dateRange = getSiteDateRange(date);
    if (!dateRange || dateRange.start.toISOString().slice(0, 10) !== date) {
      sendError(res, 400, "A valid date is required. Use YYYY-MM-DD.");
      return;
    }

    const bookings = await prisma.booking.findMany({
      where: {
        AND: [
          getSiteBookingFilter(actor),
          { OR: [
            { checkedInAt: { gte: dateRange.start, lt: dateRange.end } },
            { checkedOutAt: { gte: dateRange.start, lt: dateRange.end } },
          ] },
        ],
      },
      include: {
        resident: { select: { fullName: true, phone: true, email: true, nationality: true, mealType: true, gender: true, company: true, department: true, title: true } },
        bed: { include: { room: { select: { name: true } } } },
      },
      orderBy: [{ checkedInAt: "asc" }, { checkedOutAt: "asc" }],
    });

    if (!bookings.length) {
      sendError(res, 400, "No check-ins or check-outs match the selected date.");
      return;
    }

    const rows = bookings.map((booking) => ({
      "Booking ID": booking.bookingNumber,
      Room: booking.bed.room.name,
      Bed: booking.bed.name,
      "Booking Status": booking.status,
      "Resident Name": booking.resident.fullName,
      "Email": booking.resident.email ?? "",
      "Phone": booking.resident.phone,
      
      Nationality: booking.resident.nationality ?? "",
      "Meal Type": booking.resident.mealType,
      Gender: booking.resident.gender,
      Company: booking.resident.company ?? "",
      Department: booking.resident.department,
      Title: booking.resident.title ?? "",
      "Start Date": formatTimestapWithoutHours(booking.startedAt),
      "End Date": formatTimestapWithoutHours(booking.endedAt),
      "Checked In At": formatTimestamp(booking.checkedInAt),
      "Checked Out At": formatTimestamp(booking.checkedOutAt),
    }));
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet["!cols"] = [
      { wch: 20 }, { wch: 20 }, { wch: 18 }, { wch: 28 }, { wch: 20 },
      { wch: 18 }, { wch: 14 }, { wch: 25 }, { wch: 20 }, { wch: 24 }, { wch: 24 },
    ];
    XLSX.utils.book_append_sheet(workbook, worksheet, "Bookings");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    const filename = `check-ins-check-outs-${date}.xlsx`;

    await notifyActor(req, { title: "Daily check-in and check-out export successful", message: `${bookings.length} bookings exported for ${date}`, type: "SUCCESS" });
    await auditActor(req, actor, { action: "Export", resource: "booking", description: `Exported ${bookings.length} check-in/check-out bookings for ${date}.` });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(buffer);
  } catch (error) {
    console.error("Export daily check-ins and check-outs error:", error);
    if (res.headersSent) return;
    sendError(res, 500, "Failed to export daily check-ins and check-outs.");
  }
}

export async function getBookingById(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const booking = await prisma.booking.findFirst({
      where: {
        id: req.params.id as string,
        ...getSiteBookingFilter(actor),
      },
      include: {
        resident: {
          include: {
            site: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
        bed: {
          include: {
            room: {
              include: {
                floor: {
                  include: {
                    location: {
                      include: { site: true },
                    },
                  },
                },
              },
            },
          },
        },
        homeLeaves: {
          orderBy: { startedAt: "desc" },
        },
        complaints: {
          orderBy: { createdAt: "desc" },
        },
        events: {
          orderBy: { createdAt: "desc" },
        },
      },
    });

    if (!booking) {
      sendError(res, 404, "Booking not found.");
      return;
    }

    res.status(200).json({ data: booking });
  } catch (error) {
    console.error("Get booking error:", error);
    sendError(res, 500, "Failed to retrieve booking.");
  }
}

export async function createBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const {
      residentId,
      bedId,
      startedAt: startedAtInput,
      endedAt: endedAtInput,
      notes,
    } = req.body;

    if (
      typeof residentId !== "string" ||
      typeof bedId !== "string"
    ) {
      sendError(res, 400, "residentId and bedId are required.");
      return;
    }

    const startedAt = parseDate(startedAtInput);
    const endedAt = parseDate(endedAtInput);

    if (!startedAt || !endedAt || startedAt >= endedAt) {
      sendError(
        res,
        400,
        "Valid startedAt and endedAt dates are required; endedAt must be after startedAt."
      );
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const resident = await tx.resident.findFirst({
        where: {
          id: residentId,
          ...getSiteResidentFilter(actor),
        },
        select: { id: true, email: true },
      });
      const bed = await tx.bed.findFirst({
        where: {
          id: bedId,
          isActive: true,
          ...getSiteBedFilter(actor),
          room: {
            isBookable: true,
            floor: {
              location: {
                siteId: isGlobalSuperadmin(actor)
                  ? undefined
                  : actor.siteId ?? NO_MATCHING_ID,
              },
            },
          },
        },
      });

      if (!resident) {
        throw Object.assign(new Error("Resident not found or not accessible."), {
          statusCode: 404,
        });
      }

      if (!bed) {
        throw Object.assign(new Error("Bed not found, inactive, or not bookable."), {
          statusCode: 404,
        });
      }

      const conflict = await validateBookingDates(tx, {
        bedId,
        startedAt,
        endedAt,
      });

      if (conflict) {
        throw Object.assign(new Error(conflict), {
          statusCode: 409,
        });
      }

      const residentConflict = await validateResidentBookingDates(tx, {
        residentId,
        startedAt,
        endedAt,
      });

      if (residentConflict) {
        throw Object.assign(new Error(residentConflict), {
          statusCode: 409,
        });
      }

      // Manual bookings always require an explicit frontdesk check-in.
      const initialStatus = BookingStatus.CONFIRMED;
      const booking = await tx.booking.create({
        data: {
          residentId,
          bedId,
          startedAt,
          endedAt,
          status: initialStatus,
          notes:
            typeof notes === "string" && notes.trim()
              ? notes.trim()
              : null,
        },
        include: {
          resident: true,
          bed: {
            include: { room: true },
          },
        },
      });

      await refreshBedStatus(tx, bedId);

      await createBookingEvent(tx, {
        bookingId: booking.id,
        actorUserId: req.userId!,
        action: "booking_created",
        description: `Booking created with status ${initialStatus}.`,
        metadata: {
          residentId,
          bedId,
          startedAt: startedAt.toISOString(),
          endedAt: endedAt.toISOString(),
          status: initialStatus,
        },
      });

      return { booking, recipientEmail: resident.email };
    });

    const { booking, recipientEmail } = result;
    let emailSent = false;

    if (recipientEmail && await isEmailEnabled()) {
      try {
        const email = buildBookingCreatedEmail({
          residentName: booking.resident.fullName,
          bookingNumber: booking.bookingNumber,
          roomName: booking.bed.room.name,
          bedName: booking.bed.name,
          startedAt: booking.startedAt,
          endedAt: booking.endedAt,
          notes: booking.notes,
          loginEmail: recipientEmail,
        
        });

        const emailResult = await sendEmail({
          to: recipientEmail,
          ...email,
          type: "BOOKING_CREATED",
          bookingId: booking.id,
        });
        emailSent = emailResult.success;

        if (!emailSent && !emailResult.skipped) {
          await notifyActor(req, {
            title: "Booking created, email not sent",
            message: `Booking ${booking.bookingNumber} was created, but the confirmation email to ${recipientEmail} could not be sent.`,
            type: "WARNING",
          });
        }
      } catch (error) {
        console.error("Booking confirmation email error:", error);

        await notifyActor(req, {
          title: "Booking created, email not sent",
          message: `Booking ${booking.bookingNumber} was created, but the confirmation email to ${recipientEmail} could not be sent.`,
          type: "WARNING",
        });
      }
    }

    await auditBooking(req, actor, {
      bookingId: booking.bookingNumber,
      action: "booking_created",
      description: `Booking ${booking.bookingNumber} created for resident ${booking.resident.fullName}.${
        emailSent ? " Booking confirmation email was sent to the resident." : ""
      }`,
    });

    await notifyActor(req, {
      title: "Booking Successfully Created",
      message: `Booking ${booking.bookingNumber} successfully created for resident ${booking.resident.fullName}${
        emailSent ? " and the confirmation email was sent" : ""
      }`,
      type: "SUCCESS",
    });

    res.status(201).json({
      message: "Booking created successfully.",
      data: booking,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      sendError(res, 409, "A conflicting booking already exists.");
      return;
    }

    console.error("Create booking error:", error);
    sendError(res, 500, "Failed to create booking.");
  }
}

async function importBookings(
  req: AuthRequest,
  res: Response,
  allowNewResidents: boolean,
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  if (!req.file) {
    res.status(400).json({ message: "An .xlsx file is required." });
    return;
  }

  try {
    // Keep Excel dates as serial numbers so parsing their calendar date does not
    // apply the server's local timezone and shift date-only values by one day.
    const workbook = XLSX.read(req.file.buffer, { type: "buffer", cellDates: false });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) {
      res.status(400).json({ message: "The workbook contains no worksheet." });
      return;
    }
    const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
      workbook.Sheets[sheetName], { defval: "" },
    );
    if (!rawRows.length || rawRows.length > 1000) {
      res.status(400).json({ message: rawRows.length ? "A maximum of 1,000 bookings can be imported per file." : "The worksheet contains no booking rows." });
      return;
    }

    const rows = rawRows.map((raw, index) => {
      const values: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw)) values[normalizeHeader(key)] = value;
      const dateValue = (value: unknown): Date | null => {
        if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
        if (typeof value === "number") {
          const parts = XLSX.SSF.parse_date_code(value);
          if (parts) return new Date(Date.UTC(parts.y, parts.m - 1, parts.d));
        }
        if (typeof value === "string" && value.trim()) {
          const parsed = new Date(value.trim());
          if (!Number.isNaN(parsed.getTime())) return parsed;
        }
        return null;
      };
      const homeLeaveValue = values["homeleave?"];
      const parsedHomeLeave = parseBoolean(homeLeaveValue);
      const homeLeave = parsedHomeLeave === true;
      const startedAt = dateValue(values.started_at);
      const excelEndedAt = dateValue(values.ended_at);
      return {
        row: index + 2,
        fullName: readString(values.fullname),
        email: normalizeEmail(readString(values.email)),
        gender: parseGender(values.gender),
        mealType: readString(values.mealtype),
        phone: readString(values.phone),
        siteName: readString(values.sitename),
        locationName: readString(values.locationname),
        floorName: readString(values.floorname),
        nationality: readString(values.nationality),
        company: readString(values.company),
        department: readString(values.department),
        title: readString(values.title),
        roomName: readString(values.roomname),
        bedName: readString(values.bedname),
        startedAt,
        endedAt: homeLeave ? (startedAt ? addOneYear(startedAt) : null) : excelEndedAt,
        leaveStartedAt: homeLeave ? excelEndedAt : null,
        status: (readString(values.status).toUpperCase() || BookingStatus.CONFIRMED) as BookingStatus,
        notes: readString(values.notes),
        homeLeave,
        homeLeaveInvalid:
          parsedHomeLeave === null && readString(homeLeaveValue) !== "",
      };
    });
    const requiredHeaders = allowNewResidents
      ? ["fullname", "sitename", "locationname", "floorname", "roomname", "bedname", "started_at", "ended_at"]
      : ["email", "locationname", "floorname", "roomname", "bedname", "started_at", "ended_at"];
    const headers = new Set(Object.keys(rawRows[0]).map(normalizeHeader));
    const missingHeaders = requiredHeaders.filter((header) => !headers.has(header));
    if (missingHeaders.length) {
      res.status(400).json({ message: "Required Excel columns are missing.", missingColumns: missingHeaders, requiredColumns: requiredHeaders });
      return;
    }

    const errors: Array<{ row: number; fullName: string; message: string }> = [];
    const seenEmails = new Set<string>();
    rows.forEach((row) => {
      const issue = (message: string) => errors.push({ row: row.row, fullName: row.fullName, message });
      if ((!allowNewResidents && !row.email) || (row.email && !isValidEmail(row.email))) issue("A valid email is required for an existing resident; provided emails must be valid.");
      if (!row.locationName || !row.floorName || !row.roomName || !row.bedName) issue("locationName, floorName, roomName, and bedName are required.");
      const endOrLeaveStartAt = row.homeLeave ? row.leaveStartedAt : row.endedAt;
      if (!row.startedAt || !endOrLeaveStartAt || row.startedAt >= endOrLeaveStartAt) issue("Valid started_at and ended_at dates are required; ended_at must be after started_at.");
      if (!BOOKING_IMPORT_STATUSES.has(row.status)) issue("status must be CONFIRMED, IN_HOUSE, HOME_LEAVE, CHECKED_OUT, CANCELLED, or ARCHIVED.");
      if (row.homeLeaveInvalid) issue("HomeLeave? must be YES or NO; leave blank for NO.");
      if (row.email && seenEmails.has(row.email)) issue("Duplicate email in this Excel file.");
      if (row.email) seenEmails.add(row.email);
    });

    const [existingResidents, beds] = await Promise.all([
      seenEmails.size ? prisma.resident.findMany({
        where: { email: { in: [...seenEmails] } },
        select: { id: true, email: true, siteId: true },
      }) : Promise.resolve([]),
      prisma.bed.findMany({
        where: {
          isActive: true,
          ...getSiteBedFilter(actor),
          room: { isBookable: true },
        },
        include: { room: { include: { floor: { include: { location: { include: { site: true } } } } } } },
      }),
    ]);
    const residentsByEmail = new Map<string, typeof existingResidents>();
    for (const resident of existingResidents) {
      if (!resident.email) continue;
      const key = normalizeEmail(resident.email);
      residentsByEmail.set(key, [...(residentsByEmail.get(key) ?? []), resident]);
    }
    const bedsByKey = new Map<string, typeof beds>();
    const normalizeName = (value: string) => value.trim().toLowerCase();
    const bedKeyFor = (bed: (typeof beds)[number]) => allowNewResidents
      ? [bed.room.floor.location.site.name, bed.room.floor.location.name, bed.room.floor.name, bed.room.name, bed.name].map(normalizeName).join("|")
      : [bed.room.floor.location.name, bed.room.floor.name, bed.room.name, bed.name].map(normalizeName).join("|");
    const rowBedKeyFor = (row: (typeof rows)[number]) => allowNewResidents
      ? [row.siteName, row.locationName, row.floorName, row.roomName, row.bedName].map(normalizeName).join("|")
      : [row.locationName, row.floorName, row.roomName, row.bedName].map(normalizeName).join("|");
    for (const bed of beds) {
      const key = bedKeyFor(bed);
      bedsByKey.set(key, [...(bedsByKey.get(key) ?? []), bed]);
    }
    for (const row of rows) {
      const matchedResidents = residentsByEmail.get(row.email) ?? [];
      const matchedResident = matchedResidents.length === 1 ? matchedResidents[0] : null;
      if (matchedResidents.length > 1) errors.push({ row: row.row, fullName: row.fullName, message: "This email matches multiple residents; use a unique email or import the booking with a new resident record." });
      if (!matchedResident && !allowNewResidents) errors.push({ row: row.row, fullName: row.fullName, message: "No resident was found for this email." });
      if (!matchedResident && allowNewResidents) {
        if (!row.fullName) errors.push({ row: row.row, fullName: row.fullName, message: "fullName is required for a new resident." });
        if (!row.siteName) errors.push({ row: row.row, fullName: row.fullName, message: "siteName is required for a new resident." });
      }
      const bedKey = rowBedKeyFor(row);
      const matches = bedsByKey.get(bedKey) ?? [];
      if (matches.length !== 1) errors.push({ row: row.row, fullName: row.fullName, message: matches.length ? "siteName, locationName, floorName, roomName, and bedName do not uniquely identify a bed." : "Bed not found, inactive, not bookable, or not accessible. Check the site, location, floor, room, and bed names." });
      else if (matchedResident && matchedResident.siteId !== matches[0].room.floor.location.siteId) {
        errors.push({ row: row.row, fullName: row.fullName, message: "The resident and room must belong to the same site." });
      }
    }
    if (errors.length) {
      res.status(400).json({ message: "Booking import validation failed. No records were created.", totalRows: rows.length, errorCount: errors.length, errors });
      return;
    }

    const created = await prisma.$transaction(async (tx) => {
      const imported = [];
      for (const row of rows) {
        const bedKey = rowBedKeyFor(row);
        const bed = (bedsByKey.get(bedKey) ?? [])[0];
        let residentId = (residentsByEmail.get(row.email) ?? [])[0]?.id;
        if (!residentId && allowNewResidents) {
          const resident = await tx.resident.create({
            data: {
              email: row.email || null,
              siteId: bed.room.floor.location.siteId,
              fullName: row.fullName,
              phone: row.phone || null,
              gender: row.gender,
              nationality: row.nationality || null,
              mealType: row.mealType || null,
              company: row.company || null,
              department: row.department || null,
              title: row.title || null,
            },
          });
          residentId = resident.id;
          if (row.email) residentsByEmail.set(row.email, [resident]);
        }
        if (!residentId) throw new Error("Existing resident could not be resolved.");
        const conflict = await validateBookingDates(tx, { bedId: bed.id, startedAt: row.startedAt!, endedAt: row.endedAt! });
        if (conflict) throw Object.assign(new Error(conflict), { importRow: row.row });
        const residentConflict = await validateResidentBookingDates(tx, { residentId, startedAt: row.startedAt!, endedAt: row.endedAt! });
        if (residentConflict) throw Object.assign(new Error(residentConflict), { importRow: row.row });
        const initialStatus = row.status === BookingStatus.CANCELLED || row.status === BookingStatus.ARCHIVED
          ? row.status
          : row.homeLeave
            ? BookingStatus.HOME_LEAVE
            : getInitialBookingStatus(row.startedAt!, row.endedAt!);
        const booking = await tx.booking.create({
          data: {
            residentId,
            bedId: bed.id,
            startedAt: row.startedAt!,
            endedAt: row.endedAt!,
            status: initialStatus,
            ...(initialStatus === BookingStatus.IN_HOUSE || initialStatus === BookingStatus.HOME_LEAVE || initialStatus === BookingStatus.CHECKED_OUT
              ? { checkedInAt: row.startedAt! }
              : {}),
            ...(initialStatus === BookingStatus.CHECKED_OUT ? { checkedOutAt: row.endedAt! } : {}),
            notes: row.notes || null,
          },
          select: { id: true, bookingNumber: true, resident: { select: { fullName: true } } },
        });
        await refreshBedStatus(tx, bed.id);
        await createBookingEvent(tx, { bookingId: booking.id, actorUserId: req.userId!, action: "booking_created", description: `Booking imported from Excel with status ${initialStatus}.`, metadata: { residentId, bedId: bed.id, startedAt: row.startedAt!.toISOString(), endedAt: row.endedAt!.toISOString(), status: initialStatus } });
        if (row.homeLeave) {
          const homeLeave = await tx.homeLeave.create({
            data: {
              bookingId: booking.id,
              startedAt: row.leaveStartedAt!,
              status: HomeLeaveStatus.ACTIVE,
            },
          });
          await createBookingEvent(tx, {
            bookingId: booking.id,
            actorUserId: req.userId!,
            action: "home_leave_started",
            description: "Home leave automatically created from Excel import.",
            metadata: { homeLeaveId: homeLeave.id, startedAt: row.leaveStartedAt!.toISOString() },
          });
        }
        imported.push(booking);
      }
      return imported;
    }, { maxWait: 10000, timeout: 60000 });

    await auditActor(req, actor, { action: "import", resource: "booking", description: `Imported ${created.length} bookings from Excel`, after: { filename: req.file.originalname, bookingNumbers: created.map((booking) => booking.bookingNumber) } });
    await notifyActor(req, { title: "Booking Import Completed", message: `${created.length} bookings were imported successfully.`, type: "SUCCESS" });
    res.status(201).json({ message: `${created.length} bookings imported successfully.`, importedBookings: created.length });
  } catch (error) {
    const importRow = typeof error === "object" && error !== null && "importRow" in error ? Number((error as { importRow: unknown }).importRow) : null;
    if (importRow) {
      res.status(409).json({ message: "Booking import validation failed. No records were created.", errors: [{ row: importRow, message: (error as Error).message }] });
      return;
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      sendError(res, 409, "A conflicting booking or resident record already exists.");
      return;
    }
    console.error("Booking import error:", error);
    sendError(res, 500, "Failed to import bookings.");
  }
}

export async function importBookingsFromExcel(req: AuthRequest, res: Response): Promise<void> {
  return importBookings(req, res, true);
}

export async function importBookingsForExistingResidents(req: AuthRequest, res: Response): Promise<void> {
  return importBookings(req, res, false);
}

export async function checkInBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    let complaintToken: string | undefined;

    const booking = await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (existing.status !== BookingStatus.CONFIRMED) {
        throw Object.assign(
          new Error("Only confirmed bookings can be checked in."),
          { statusCode: 409 }
        );
      }

      const updated = await tx.booking.updateMany({
        where: {
          id: existing.id,
          status: BookingStatus.CONFIRMED,
        },
        data: {
          status: BookingStatus.IN_HOUSE,
          checkedInAt: new Date(),
        },
      });

      if (updated.count !== 1) {
        throw Object.assign(
          new Error("The booking was changed by another request."),
          { statusCode: 409 }
        );
      }

      const result = await tx.booking.findUniqueOrThrow({
        where: { id: existing.id },
        include: {
          resident: true,
          bed: {
            include: {
              room: {
                include: {
                  floor: {
                    include: {
                      location: {
                        include: { site: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });

      await refreshBedStatus(tx, existing.bedId);

      await createBookingEvent(tx, {
        bookingId: existing.id,
        actorUserId: req.userId!,
        action: "checked_in",
        description: "Resident checked in.",
      });

      complaintToken = await createComplaintFeedbackToken(tx, existing.id);

      return result;
    });

    const recipientEmail = booking.resident.email;
    const location = booking.bed.room.floor.location;
    let emailSent = false;

    if (recipientEmail && await isEmailEnabled()) {
      try {
        const email = buildCheckInWelcomeEmail({
          residentName: booking.resident.fullName,
          bookingNumber: booking.bookingNumber,
          siteName: location.site.name,
          locationName: location.name,
          roomName: booking.bed.room.name,
          bedName: booking.bed.name,
          checkedInAt: booking.checkedInAt ?? new Date(),
          complaintUrl: complaintToken
            ? buildComplaintFeedbackUrl(booking.id, complaintToken)
            : undefined,
        });

        const emailResult = await sendEmail({
          to: recipientEmail,
          ...email,
          attachments: CHECK_IN_EMAIL_ATTACHMENTS,
          type: "CHECK_IN_WELCOME",
          bookingId: booking.id,
          siteId: location.site.id,
        });

        emailSent = emailResult.success;

        if (!emailSent && !emailResult.skipped) {
          await notifyActor(req, {
            title: "Resident checked in, email not sent",
            message: `Resident ${booking.resident.fullName} checked in, but the welcome email to ${recipientEmail} could not be sent.`,
            type: "WARNING",
          });
        }
      } catch (error) {
        console.error("Check-in welcome email error:", error);

        await notifyActor(req, {
          title: "Resident checked in, email not sent",
          message: `Resident ${booking.resident.fullName} checked in, but the welcome email to ${recipientEmail} could not be sent.`,
          type: "WARNING",
        });
      }
    }

    await auditBooking(req, actor, {
      bookingId: booking.bookingNumber,
      action: "booking_checked_in",
      description: `Resident checked in.${
        emailSent ? " Welcome email was sent to the resident." : ""
      }`,
    })

    await notifyActor(req, {
      title: "Resident checked in",
      message: `Resident ${booking.resident.fullName} with booking id ${booking.bookingNumber} successfully checked in${
        emailSent ? " and the welcome email was sent" : ""
      }`,
      type: "SUCCESS"
    })

    res.status(200).json({
      message: "Resident checked in successfully.",
      data: booking,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Check-in error:", error);
    sendError(res, 500, "Failed to check in resident.");
  }
}

export async function cancelBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const reason =
      typeof req.body.reason === "string"
        ? req.body.reason.trim()
        : "Cancelled by receptionist";

    const booking = await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (existing.status !== BookingStatus.CONFIRMED) {
        throw Object.assign(
          new Error("Only confirmed bookings can be cancelled using this endpoint."),
          { statusCode: 409 }
        );
      }

      const updated = await tx.booking.updateMany({
        where: {
          id: existing.id,
          status: BookingStatus.CONFIRMED,
        },
        data: {
          status: BookingStatus.CANCELLED,
          cancelledAt: new Date(),
          cancellationReason: reason,
        },
      });

      if (updated.count !== 1) {
        throw Object.assign(
          new Error("The booking was changed by another request."),
          { statusCode: 409 }
        );
      }

      await refreshBedStatus(tx, existing.bedId);

      await createBookingEvent(tx, {
        bookingId: existing.id,
        actorUserId: req.userId!,
        action: "booking_cancelled",
        description: reason,
      });

      return tx.booking.findUniqueOrThrow({
        where: { id: existing.id },
        include: { resident: true, bed: true },
      });
    });

    await auditBooking(req, actor, {
      bookingId: booking.bookingNumber,
      action: "booking_cancelled",
      description: reason,
    });

    await notifyActor( req, {
      title: "Booking cancelled",
      message: `Booking ${booking.bookingNumber} cancelled`
    })

    res.status(200).json({
      message: "Booking cancelled successfully.",
      data: booking,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Cancel booking error:", error);
    sendError(res, 500, "Failed to cancel booking.");
  }
}

export async function startHomeLeave(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const startedAt = parseDate(req.body.startedAt);

    if (!startedAt) {
      sendError(res, 400, "startedAt must be a valid date.");
      return;
    }

    const today = new Date().toISOString().slice(0, 10);
    const isUpcoming = startedAt.toISOString().slice(0, 10) > today;
    const activateNow = !isUpcoming;

    const result = await prisma.$transaction(async (tx) => {
      const booking = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!booking) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (booking.status !== BookingStatus.IN_HOUSE) {
        throw Object.assign(
          new Error("Only in-house residents can start home leave."),
          { statusCode: 409 }
        );
      }

      const existingLeave = await tx.homeLeave.findFirst({
        where: {
          bookingId: booking.id,
          status: { in: [HomeLeaveStatus.UPCOMING, HomeLeaveStatus.ACTIVE] },
        },
      });

      if (existingLeave) {
        throw Object.assign(
          new Error("This booking already has an active or upcoming home leave."),
          { statusCode: 409 }
        );
      }

      if (activateNow) {
        const updated = await tx.booking.updateMany({
          where: {
            id: booking.id,
            status: BookingStatus.IN_HOUSE,
          },
          data: {
            status: BookingStatus.HOME_LEAVE,
          },
        });

        if (updated.count !== 1) {
          throw Object.assign(
            new Error("The booking was changed by another request."),
            { statusCode: 409 }
          );
        }
      }

      const homeLeave = await tx.homeLeave.create({
        data: {
          bookingId: booking.id,
          startedAt,
          reason:
            typeof req.body.reason === "string"
              ? req.body.reason.trim() || null
              : null,
          status: isUpcoming ? HomeLeaveStatus.UPCOMING : HomeLeaveStatus.ACTIVE,
        },
      });

      await refreshBedStatus(tx, booking.bedId);

      await createBookingEvent(tx, {
        bookingId: booking.id,
        actorUserId: req.userId!,
        action: activateNow ? "home_leave_started" : "home_leave_scheduled",
        description: activateNow
          ? "Resident started home leave."
          : "Home leave scheduled.",
        metadata: {
          homeLeaveId: homeLeave.id,
          startedAt: startedAt.toISOString(),
        },
      });

      return { bookingId: booking.id, homeLeave, activateNow };
    });

    await auditBooking(req, actor, {
      bookingId: result.bookingId,
      action: result.activateNow ? "home_leave_started" : "home_leave_scheduled",
      description: result.activateNow
        ? "Resident started home leave."
        : "Home leave scheduled.",
    });

    await notifyActor(req, {
      title: result.activateNow ? "Resident started home leave" : "Home leave scheduled",
      message: result.activateNow
        ? `Resident with booking id ${result.homeLeave.bookingId} started home leave`
        : `Home leave scheduled for booking id ${result.homeLeave.bookingId} on ${startedAt.toDateString()}`
    })

    res.status(201).json({
      message: "Home leave recorded successfully.",
      data: result.homeLeave,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Start home leave error:", error);
    sendError(res, 500, "Failed to record home leave.");
  }
}

export async function returnFromHomeLeave(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const booking = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!booking) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (booking.status !== BookingStatus.HOME_LEAVE) {
        throw Object.assign(
          new Error("This booking is not currently on home leave."),
          { statusCode: 409 }
        );
      }

      const activeLeave = await tx.homeLeave.findFirst({
        where: {
          bookingId: booking.id,
          status: HomeLeaveStatus.ACTIVE,
        },
        orderBy: { startedAt: "desc" },
      });

      if (!activeLeave) {
        throw Object.assign(
          new Error("Active home leave record not found."),
          { statusCode: 409 }
        );
      }

      const leaveUpdated = await tx.homeLeave.updateMany({
        where: {
          id: activeLeave.id,
          status: HomeLeaveStatus.ACTIVE,
        },
        data: {
          status: HomeLeaveStatus.RETURNED,
          returnedAt: new Date(),
        },
      });

      if (leaveUpdated.count !== 1) {
        throw Object.assign(
          new Error("Home leave was changed by another request."),
          { statusCode: 409 }
        );
      }

      const bookingUpdated = await tx.booking.updateMany({
        where: {
          id: booking.id,
          status: BookingStatus.HOME_LEAVE,
        },
        data: {
          status: BookingStatus.IN_HOUSE,
        },
      });

      if (bookingUpdated.count !== 1) {
        throw Object.assign(
          new Error("The booking was changed by another request."),
          { statusCode: 409 }
        );
      }

      await refreshBedStatus(tx, booking.bedId);

      await createBookingEvent(tx, {
        bookingId: booking.id,
        actorUserId: req.userId!,
        action: "home_leave_returned",
        description: "Resident returned from home leave.",
        metadata: { homeLeaveId: activeLeave.id },
      });

      return tx.booking.findUniqueOrThrow({
        where: { id: booking.id },
        include: { resident: true, bed: true, homeLeaves: true },
      });
    });

    await auditBooking(req, actor, {
      bookingId: result.id,
      action: "home_leave_returned",
      description: "Resident returned from home leave.",
    });

    await notifyActor(req, {
      title:"Resident returned from home leave",
      message:`Resident ${result.resident.fullName} with booking id ${result.bookingNumber} returned from home leave`,
    })

    res.status(200).json({
      message: "Resident return recorded successfully.",
      data: result,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Return from home leave error:", error);
    sendError(res, 500, "Failed to record resident return.");
  }
}

export async function listHomeLeaves(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const page = parsePositiveInteger(req.query.page, 1);
    const limit = parsePositiveInteger(
      req.query.limit,
      DEFAULT_PAGE_SIZE,
      MAX_PAGE_SIZE
    );
    const search =
      typeof req.query.search === "string"
        ? req.query.search.trim()
        : "";
    const locationId =
      typeof req.query.locationId === "string"
        ? req.query.locationId.trim()
        : "";
    const floorId =
      typeof req.query.floorId === "string" ? req.query.floorId.trim() : "";
    const status = req.query.status;
    const startedAtFrom = typeof req.query.startedAtFrom === "string" ? req.query.startedAtFrom : "";
    const startedAtTo = typeof req.query.startedAtTo === "string" ? req.query.startedAtTo : "";

    const bedFilter: Prisma.BookingWhereInput | null =
      locationId || floorId
        ? {
            bed: {
              room: {
                floor: {
                  ...(floorId ? { id: floorId } : {}),
                  ...(locationId ? { locationId } : {}),
                },
              },
            },
          }
        : null;

    const siteBookingFilter = getSiteBookingFilter(actor);
    const baseBookingFilter: Prisma.BookingWhereInput = bedFilter
      ? { AND: [siteBookingFilter, bedFilter] }
      : siteBookingFilter;
    const where: Prisma.HomeLeaveWhereInput = {
      booking: baseBookingFilter,
    };

    if (req.query.residentId) {
      if (typeof req.query.residentId !== "string") {
        sendError(res, 400, "Invalid residentId.");
        return;
      }

      where.booking = {
        ...baseBookingFilter,
        residentId: req.query.residentId,
      };
    }

    const fromRange = startedAtFrom ? getSiteDateRange(startedAtFrom) : null;
    const toRange = startedAtTo ? getSiteDateRange(startedAtTo) : null;
    if ((startedAtFrom && !fromRange) || (startedAtTo && !toRange)) {
      sendError(res, 400, "Invalid home leave date filter. Use YYYY-MM-DD.");
      return;
    }
    if (fromRange && toRange && fromRange.start > toRange.start) {
      sendError(res, 400, "Start date must be on or before end date.");
      return;
    }
    if (fromRange || toRange) {
      where.startedAt = toRange ? { lt: toRange.end } : undefined;
      where.AND = [
        ...(fromRange ? [{ OR: [{ returnedAt: null }, { returnedAt: { gte: fromRange.start } }] } as Prisma.HomeLeaveWhereInput] : []),
      ];
    }

    if (status !== undefined) {
      if (
        typeof status !== "string" ||
        !Object.values(HomeLeaveStatus).includes(status as HomeLeaveStatus)
      ) {
        sendError(res, 400, "Invalid home leave status.");
        return;
      }

      where.status = status as HomeLeaveStatus;
    }

    if (search) {
      where.OR = [
        { reason: { contains: search, mode: "insensitive" } },
        {
          booking: {
            bookingNumber: { contains: search, mode: "insensitive" },
          },
        },
        {
          booking: {
            resident: {
              fullName: { contains: search, mode: "insensitive" },
            },
          },
        },
        {
          booking: {
            bed: {
              room: {
                name: { contains: search, mode: "insensitive" },
              },
            },
          },
        },
      ];
    }

    if (req.query.idsOnly === "true") {
      const homeLeaves = await prisma.homeLeave.findMany({
        where,
        select: { id: true },
      });

      res.status(200).json({ ids: homeLeaves.map((homeLeave) => homeLeave.id) });
      return;
    }

    const [total, homeLeaves] = await prisma.$transaction([
      prisma.homeLeave.count({ where }),
      prisma.homeLeave.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { startedAt: "desc" },
        include: {
          booking: {
            select: {
              id: true,
              bookingNumber: true,
              status: true,
              resident: {
                select: { fullName: true },
              },
              bed: {
                select: {
                  name: true,
                  room: {
                    select: { name: true },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    res.status(200).json({
      data: homeLeaves,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("List home leaves error:", error);
    sendError(res, 500, "Failed to retrieve home leaves.");
  }
}

export async function deleteHomeLeave(
  req: AuthRequest,
  res: Response,
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const homeLeave = await prisma.$transaction(async (tx) => {
      const existing = await tx.homeLeave.findFirst({
        where: {
          id: req.params.id as string,
          booking: getSiteBookingFilter(actor),
        },
        include: {
          booking: {
            select: {
              id: true,
              bookingNumber: true,
              status: true,
              bedId: true,
              resident: { select: { fullName: true } },
            },
          },
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Home leave not found."), { statusCode: 404 });
      }

      await tx.homeLeave.delete({ where: { id: existing.id } });
      if (existing.status === HomeLeaveStatus.ACTIVE && existing.booking.status === BookingStatus.HOME_LEAVE) {
        await tx.booking.update({
          where: { id: existing.booking.id },
          data: { status: BookingStatus.IN_HOUSE },
        });
        await refreshBedStatus(tx, existing.booking.bedId);
      }

      return existing;
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "home_leave",
      resourceId: homeLeave.id,
      description: `Home leave for booking ${homeLeave.booking.bookingNumber} permanently deleted.`,
      before: homeLeave,
    });
    await notifyActor(req, {
      title: "Home leave deleted",
      message: `Home leave for ${homeLeave.booking.resident.fullName} was permanently deleted.`,
      type: "WARNING",
    });

    res.status(200).json({ message: "Home leave deleted successfully." });
  } catch (error) {
    const statusCode = typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 0;
    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }
    console.error("Delete home leave error:", error);
    sendError(res, 500, "Failed to delete home leave.");
  }
}

export async function bulkDeleteHomeLeaves(
  req: AuthRequest,
  res: Response,
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set<string>(rawIds.filter((id: unknown): id is string => typeof id === "string" && id.trim().length > 0))];
    if (!ids.length) {
      sendError(res, 400, "Select at least one home leave to delete.");
      return;
    }
    const homeLeaves = await prisma.$transaction(async (tx) => {
      const existing = await tx.homeLeave.findMany({
        where: { id: { in: ids }, booking: getSiteBookingFilter(actor) },
        include: {
          booking: {
            select: {
              id: true,
              bookingNumber: true,
              status: true,
              bedId: true,
              resident: { select: { fullName: true } },
            },
          },
        },
      });
      if (existing.length !== ids.length) {
        throw Object.assign(new Error("One or more home leaves were not found."), { statusCode: 404 });
      }

      await tx.homeLeave.deleteMany({ where: { id: { in: ids } } });
      const affectedBookings = new Map<string, string>();
      for (const leave of existing) {
        if (leave.status === HomeLeaveStatus.ACTIVE && leave.booking.status === BookingStatus.HOME_LEAVE) {
          affectedBookings.set(leave.booking.id, leave.booking.bedId);
        }
      }
      for (const [bookingId, bedId] of affectedBookings) {
        await tx.booking.update({ where: { id: bookingId }, data: { status: BookingStatus.IN_HOUSE } });
        await refreshBedStatus(tx, bedId);
      }
      return existing;
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "home_leave",
      description: `${homeLeaves.length} home leaves permanently deleted.`,
      before: homeLeaves,
    });
    await notifyActor(req, {
      title: "Home leaves deleted",
      message: `${homeLeaves.length} home leaves were permanently deleted.`,
      type: "WARNING",
    });
    res.status(200).json({ message: `${homeLeaves.length} home leaves deleted successfully.`, deleted: homeLeaves.length });
  } catch (error) {
    const statusCode = typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 0;
    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }
    console.error("Bulk delete home leaves error:", error);
    sendError(res, 500, "Failed to delete home leaves.");
  }
}

export async function exportHomeLeavesToExcel(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const getParam = (name: string) => typeof req.query[name] === "string" ? (req.query[name] as string).trim() : "";
    const startedAtFrom = getParam("startedAtFrom");
    const startedAtTo = getParam("startedAtTo");
    const fromRange = startedAtFrom ? getSiteDateRange(startedAtFrom) : null;
    const toRange = startedAtTo ? getSiteDateRange(startedAtTo) : null;
    if ((startedAtFrom && !fromRange) || (startedAtTo && !toRange)) {
      sendError(res, 400, "Invalid home leave date filter. Use YYYY-MM-DD.");
      return;
    }
    if (fromRange && toRange && fromRange.start > toRange.start) {
      sendError(res, 400, "Start date must be on or before end date.");
      return;
    }

    const status = getParam("status");
    if (status && !Object.values(HomeLeaveStatus).includes(status as HomeLeaveStatus)) {
      sendError(res, 400, "Invalid home leave status.");
      return;
    }
    const search = getParam("search");
    const where: Prisma.HomeLeaveWhereInput = {
      booking: getSiteBookingFilter(actor),
      ...(status ? { status: status as HomeLeaveStatus } : {}),
      ...(toRange ? { startedAt: { lt: toRange.end } } : {}),
      ...(fromRange ? { OR: [{ returnedAt: null }, { returnedAt: { gte: fromRange.start } }] } : {}),
      ...(search ? { OR: [
        { reason: { contains: search, mode: "insensitive" } },
        { booking: { bookingNumber: { contains: search, mode: "insensitive" } } },
        { booking: { resident: { fullName: { contains: search, mode: "insensitive" } } } },
        { booking: { bed: { room: { name: { contains: search, mode: "insensitive" } } } } },
      ] } : {}),
    };

    // Keep date overlap and text search as separate AND conditions when both are supplied.
    if (fromRange && search) {
      where.AND = [
        { OR: [{ returnedAt: null }, { returnedAt: { gte: fromRange.start } }] },
        { OR: [
          { reason: { contains: search, mode: "insensitive" } },
          { booking: { bookingNumber: { contains: search, mode: "insensitive" } } },
          { booking: { resident: { fullName: { contains: search, mode: "insensitive" } } } },
          { booking: { bed: { room: { name: { contains: search, mode: "insensitive" } } } } },
        ] },
      ];
      delete where.OR;
    }

    const homeLeaves = await prisma.homeLeave.findMany({
      where,
      orderBy: { startedAt: "desc" },
      include: { booking: { include: { resident: true, bed: { include: { room: true } } } } },
    });
    if (homeLeaves.length === 0) {
      sendError(res, 400, "No home leaves match the selected filters. Nothing to export.");
      return;
    }

    const rows = homeLeaves.map(({ booking, ...leave }) => ({
      "Booking ID": booking.bookingNumber,
      "Resident Name": booking.resident.fullName,
      Room: booking.bed.room.name,
      Bed: booking.bed.name,
      "Leave Started": formatTimestapWithoutHours(leave.startedAt),
      "Returned At": formatTimestamp(leave.returnedAt) ?? "",
      Reason: leave.reason ?? "",
      Status: leave.status,
    }));
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet["!cols"] = [20, 28, 20, 18, 20, 20, 32, 16].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(workbook, worksheet, "Home Leaves");
    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    const filename = `home-leaves-${new Date().toISOString().slice(0, 10)}.xlsx`;

    await notifyActor(req, { title: "Home leave data export successfully", message: `${homeLeaves.length} home leaves exported successfully`, type: "SUCCESS" });
    await auditActor(req, actor, { action: "Export", resource: "home_leave", description: `Exported ${homeLeaves.length} home leaves to an Excel file.` });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(buffer);
  } catch (error) {
    console.error("Export home leaves error:", error);
    if (!res.headersSent) sendError(res, 500, "Failed to export home leaves.");
  }
}

export async function updateBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const { residentId, bedId, startedAt: startedAtInput, endedAt: endedAtInput, notes } = req.body ?? {};
    const allowedFields = new Set(["residentId", "bedId", "startedAt", "endedAt", "notes"]);
    const unsupportedField = Object.keys(req.body ?? {}).find((field) => !allowedFields.has(field));
    if (unsupportedField) {
      sendError(res, 400, `Unsupported booking field: ${unsupportedField}.`);
      return;
    }
    if (Object.keys(req.body ?? {}).length === 0) {
      sendError(res, 400, "At least one booking field must be provided.");
      return;
    }
    if (residentId !== undefined && (typeof residentId !== "string" || !residentId.trim())) {
      sendError(res, 400, "residentId must be a non-empty string.");
      return;
    }
    if (bedId !== undefined && (typeof bedId !== "string" || !bedId.trim())) {
      sendError(res, 400, "bedId must be a non-empty string.");
      return;
    }
    if (startedAtInput !== undefined && !parseDate(startedAtInput)) {
      sendError(res, 400, "startedAt must be a valid date.");
      return;
    }
    if (endedAtInput !== undefined && !parseDate(endedAtInput)) {
      sendError(res, 400, "endedAt must be a valid date.");
      return;
    }
    if (notes !== undefined && notes !== null && typeof notes !== "string") {
      sendError(res, 400, "notes must be a string or null.");
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const before = await tx.booking.findFirst({
        where: { id: req.params.id as string, ...getSiteBookingFilter(actor) },
        include: { resident: true, bed: { include: { room: true } } },
      });
      if (!before) {
        throw Object.assign(new Error("Booking not found."), { statusCode: 404 });
      }
      if (before.status !== BookingStatus.CONFIRMED && before.status !== BookingStatus.IN_HOUSE) {
        throw Object.assign(new Error("Only confirmed or in-house bookings can be edited."), { statusCode: 409 });
      }

      const targetResidentId = residentId ?? before.residentId;
      const targetBedId = bedId ?? before.bedId;
      const targetStartedAt = startedAtInput !== undefined ? parseDate(startedAtInput)! : before.startedAt;
      const targetEndedAt = endedAtInput !== undefined ? parseDate(endedAtInput)! : before.endedAt;

      if (residentId !== undefined) {
        const resident = await tx.resident.findFirst({
          where: { id: targetResidentId, ...getSiteResidentFilter(actor) },
          select: { id: true },
        });
        if (!resident) {
          throw Object.assign(new Error("Resident not found or not accessible."), { statusCode: 404 });
        }
      }
      if (bedId !== undefined) {
        const bed = await tx.bed.findFirst({
          where: {
            id: targetBedId,
            isActive: true,
            ...getSiteBedFilter(actor),
            room: {
              isBookable: true,
              floor: {
                location: {
                  siteId: isGlobalSuperadmin(actor) ? undefined : actor.siteId ?? NO_MATCHING_ID,
                },
              },
            },
          },
          select: { id: true },
        });
        if (!bed) {
          throw Object.assign(new Error("Bed not found, inactive, or not bookable."), { statusCode: 404 });
        }
      }

      const conflict = await validateBookingDates(tx, {
        bedId: targetBedId,
        startedAt: targetStartedAt,
        endedAt: targetEndedAt,
        excludeBookingId: before.id,
        skipBedStatusCheck: targetBedId === before.bedId,
      });
      if (conflict) {
        throw Object.assign(new Error(conflict), { statusCode: 409 });
      }

      const residentConflict = await validateResidentBookingDates(tx, {
        residentId: targetResidentId,
        startedAt: targetStartedAt,
        endedAt: targetEndedAt,
        excludeBookingId: before.id,
      });
      if (residentConflict) {
        throw Object.assign(new Error(residentConflict), { statusCode: 409 });
      }

      const after = await tx.booking.update({
        where: { id: before.id },
        data: {
          ...(residentId !== undefined ? { residentId: targetResidentId } : {}),
          ...(bedId !== undefined ? { bedId: targetBedId } : {}),
          ...(startedAtInput !== undefined ? { startedAt: targetStartedAt } : {}),
          ...(endedAtInput !== undefined ? { endedAt: targetEndedAt } : {}),
          ...(notes !== undefined ? { notes: typeof notes === "string" ? notes.trim() || null : null } : {}),
        },
        include: { resident: true, bed: { include: { room: true } } },
      });

      if (before.bedId !== after.bedId) {
        await refreshBedStatus(tx, before.bedId);
        await refreshBedStatus(tx, after.bedId);
      } else if (before.startedAt.getTime() !== after.startedAt.getTime() || before.endedAt.getTime() !== after.endedAt.getTime()) {
        await refreshBedStatus(tx, after.bedId);
      }

      await createBookingEvent(tx, {
        bookingId: after.id,
        actorUserId: req.userId!,
        action: "booking_updated",
        description: "Booking details updated.",
        metadata: {
          previous: {
            residentId: before.residentId,
            bedId: before.bedId,
            startedAt: before.startedAt.toISOString(),
            endedAt: before.endedAt.toISOString(),
            notes: before.notes,
          },
          updated: {
            residentId: after.residentId,
            bedId: after.bedId,
            startedAt: after.startedAt.toISOString(),
            endedAt: after.endedAt.toISOString(),
            notes: after.notes,
          },
        },
      });
      return after;
    });

    await auditBooking(req, actor, {
      bookingId: result.id,
      action: "booking_updated",
      description: `Booking details updated for resident ${result.resident.fullName}.`,
    });
    await notifyActor(req, {
      title: "Booking Updated",
      message: `Booking for ${result.resident.fullName} was updated successfully.`,
      type: "INFO",
    });
    res.status(200).json({ message: "Booking updated successfully.", data: result });
  } catch (error) {
    const statusCode = typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number"
      ? error.statusCode
      : 0;
    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }
    console.error("Update booking error:", error);
    sendError(res, 500, "Failed to update booking.");
  }
}

export async function extendBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const newEndedAt = parseDate(req.body.endedAt);

    if (!newEndedAt) {
      sendError(res, 400, "A valid endedAt date is required.");
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const booking = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!booking) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (!IN_HOUSE_STATUSES.includes(booking.status)) {
        throw Object.assign(
          new Error("Only current stays can be extended."),
          { statusCode: 409 }
        );
      }

      if (newEndedAt <= booking.endedAt) {
        throw Object.assign(
          new Error("The new end date must be later than the current end date."),
          { statusCode: 400 }
        );
      }

      const conflict = await validateBookingDates(tx, {
        bedId: booking.bedId,
        startedAt: booking.startedAt,
        endedAt: newEndedAt,
        excludeBookingId: booking.id,
        skipBedStatusCheck: true,
      });

      if (conflict) {
        throw Object.assign(new Error(conflict), {
          statusCode: 409,
        });
      }

      const residentConflict = await validateResidentBookingDates(tx, {
        residentId: booking.residentId,
        startedAt: booking.startedAt,
        endedAt: newEndedAt,
        excludeBookingId: booking.id,
      });

      if (residentConflict) {
        throw Object.assign(new Error(residentConflict), {
          statusCode: 409,
        });
      }

      const updated = await tx.booking.update({
        where: { id: booking.id },
        data: { endedAt: newEndedAt },
        include: { resident: true, bed: true },
      });

      await createBookingEvent(tx, {
        bookingId: booking.id,
        actorUserId: req.userId!,
        action: "booking_extended",
        description: "Booking end date extended.",
        metadata: {
          previousEndedAt: booking.endedAt.toISOString(),
          newEndedAt: newEndedAt.toISOString(),
        },
      });

      return updated;
    });

    await auditBooking(req, actor, {
      bookingId: result.id,
      action: "booking_extended",
      description: `Booking extended until ${newEndedAt.toISOString()}.`,
    });

    await notifyActor(req, {
      title:"Booking Extended",
      message: `Booking ${result.bookingNumber} for resident ${result.resident.fullName} successfully extended`
    })

    res.status(200).json({
      message: "Booking extended successfully.",
      data: result,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Extend booking error:", error);
    sendError(res, 500, "Failed to extend booking.");
  }
}

export async function checkOutBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    let ratingToken: string | undefined;

    const booking = await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (!IN_HOUSE_STATUSES.includes(existing.status)) {
        throw Object.assign(
          new Error("Only in-house or home-leave bookings can be checked out."),
          { statusCode: 409 }
        );
      }

      const updated = await tx.booking.updateMany({
        where: {
          id: existing.id,
          status: existing.status,
        },
        data: {
          status: BookingStatus.CHECKED_OUT,
          checkedOutAt: new Date(),
        },
      });

      if (updated.count !== 1) {
        throw Object.assign(
          new Error("The booking was changed by another request."),
          { statusCode: 409 }
        );
      }

      // Close any active home-leave record if the resident checks
      // out while still on leave.
      await tx.homeLeave.updateMany({
        where: {
          bookingId: existing.id,
          status: HomeLeaveStatus.ACTIVE,
        },
        data: {
          status: HomeLeaveStatus.RETURNED,
          returnedAt: new Date(),
        },
      });
      await tx.homeLeave.updateMany({
        where: {
          bookingId: existing.id,
          status: HomeLeaveStatus.UPCOMING,
        },
        data: { status: HomeLeaveStatus.CANCELLED },
      });

      await refreshBedStatus(tx, existing.bedId);

      await createBookingEvent(tx, {
        bookingId: existing.id,
        actorUserId: req.userId!,
        action: "checked_out",
        description: "Resident checked out and returned the key.",
      });

      ratingToken = await createRatingFeedbackToken(tx, existing.id);

      return tx.booking.findUniqueOrThrow({
        where: { id: existing.id },
        include: {
          resident: true,
          bed: {
            include: {
              room: {
                include: {
                  floor: {
                    include: {
                      location: {
                        include: { site: true },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });
    });

    const recipientEmail = booking.resident.email;
    const location = booking.bed.room.floor.location;
    let emailSent = false;

    if (recipientEmail && await isEmailEnabled()) {
      try {
        const email = buildCheckOutGoodbyeEmail({
          residentName: booking.resident.fullName,
          bookingNumber: booking.bookingNumber,
          siteName: location.site.name,
          locationName: location.name,
          roomName: booking.bed.room.name,
          bedName: booking.bed.name,
          startedAt: booking.startedAt,
          endedAt: booking.endedAt,
          checkedInAt: booking.checkedInAt,
          checkedOutAt: booking.checkedOutAt ?? new Date(),
          ratingUrl: ratingToken
            ? buildRatingFeedbackUrl(booking.id, ratingToken)
            : undefined,
        });

        const emailResult = await sendEmail({
          to: recipientEmail,
          ...email,
          type: "CHECK_OUT_GOODBYE",
          bookingId: booking.id,
          siteId: location.site.id,
        });

        emailSent = emailResult.success;

        if (!emailSent && !emailResult.skipped) {
          await notifyActor(req, {
            title: "Resident checked out, email not sent",
            message: `Resident ${booking.resident.fullName} checked out, but the goodbye email to ${recipientEmail} could not be sent.`,
            type: "WARNING",
          });
        }
      } catch (error) {
        console.error("Check-out goodbye email error:", error);

        await notifyActor(req, {
          title: "Resident checked out, email not sent",
          message: `Resident ${booking.resident.fullName} checked out, but the goodbye email to ${recipientEmail} could not be sent.`,
          type: "WARNING",
        });
      }
    }

    await auditBooking(req, actor, {
      bookingId: booking.id,
      action: "booking_checked_out",
      description: `Resident checked out.${
        emailSent ? " Goodbye email was sent to the resident." : ""
      }`,
    });

    await notifyActor(req, {
      title:"Resident checked out",
      message:`Resident ${booking.resident.fullName} with booking id ${booking.bookingNumber} checked out${
        emailSent ? " and the goodbye email was sent" : ""
      }`
    })

    res.status(200).json({
      message: "Resident checked out successfully.",
      data: booking,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Checkout error:", error);
    sendError(res, 500, "Failed to check out resident.");
  }
}

export async function sendNearEndReminder(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const booking = await prisma.booking.findFirst({
      where: {
        id: req.params.id as string,
        ...getSiteBookingFilter(actor),
      },
      include: {
        resident: true,
        bed: {
          include: {
            room: {
              include: {
                floor: {
                  include: {
                    location: {
                      include: { site: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!booking) {
      sendError(res, 404, "Booking not found.");
      return;
    }

    if (!IN_HOUSE_STATUSES.includes(booking.status)) {
      sendError(
        res,
        409,
        "Only in-house or home-leave bookings can receive a near-end reminder."
      );
      return;
    }

    if (!(await isEmailEnabled())) {
      sendError(res, 409, "Email sending is disabled.");
      return;
    }

    const recipientEmail = booking.resident.email;
    if (!recipientEmail) {
      sendError(res, 409, "This resident has no email address for reminders.");
      return;
    }

    const location = booking.bed.room.floor.location;

    const email = buildBookingNearEndEmail({
      residentName: booking.resident.fullName,
      bookingNumber: booking.bookingNumber,
      siteName: location.site.name,
      locationName: location.name,
      roomName: booking.bed.room.name,
      bedName: booking.bed.name,
      endedAt: booking.endedAt,
    });

    const emailResult = await sendEmail({
      to: recipientEmail,
      ...email,
      type: "BOOKING_NEAR_END",
      bookingId: booking.id,
      siteId: location.site.id,
    });

    if (!emailResult.success) {
      await notifyActor(req, {
        title: "Near-end reminder not sent",
        message: `The reminder to ${recipientEmail} for booking ${booking.bookingNumber} could not be sent.`,
        type: "WARNING",
      });

      sendError(
        res,
        emailResult.skipped ? 409 : 502,
        emailResult.skipped
          ? "Email sending is disabled."
          : "Failed to send near-end reminder."
      );
      return;
    }

    await auditBooking(req, actor, {
      bookingId: booking.bookingNumber,
      action: "booking_near_end_reminder_sent",
      description: `Near-end reminder email sent to ${recipientEmail}.`,
    });

    await notifyActor(req, {
      title: "Near-end reminder sent",
      message: `Reminder sent to ${booking.resident.fullName} for booking ${booking.bookingNumber}.`,
      type: "SUCCESS",
    });

    res.status(200).json({
      message: "Reminder sent successfully.",
    });
  } catch (error) {
    console.error("Send near-end reminder error:", error);
    sendError(res, 500, "Failed to send near-end reminder.");
  }
}

export async function deleteBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const booking = await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
        select: {
          id: true,
          bookingNumber: true,
          bedId: true,
          resident: { select: { fullName: true } },
        },
      });

      if (!existing) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      await deleteBookingDependents(tx, [existing.id]);
      await tx.booking.delete({ where: { id: existing.id } });
      await refreshBedStatus(tx, existing.bedId);

      return existing;
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "booking",
      resourceId: booking.bookingNumber,
      description: `Booking ${booking.bookingNumber} permanently deleted.`,
      before: booking,
    });

    await notifyActor(req, {
      title: "Booking deleted",
      message: `Booking ${booking.bookingNumber} for ${booking.resident.fullName} was permanently deleted.`,
      type: "WARNING",
    });

    res.status(200).json({ message: "Booking deleted successfully." });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Delete booking error:", error);
    sendError(res, 500, "Failed to delete booking.");
  }
}

export async function bulkDeleteBookings(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [
      ...new Set<string>(
        rawIds.filter(
          (id: unknown): id is string =>
            typeof id === "string" && id.trim().length > 0,
        ),
      ),
    ];

    if (!ids.length) {
      sendError(res, 400, "Select at least one booking to delete.");
      return;
    }

    const bookings = await prisma.$transaction(async (tx) => {
      const existing = await tx.booking.findMany({
        where: {
          id: { in: ids },
          ...getSiteBookingFilter(actor),
        },
        select: {
          id: true,
          bookingNumber: true,
          bedId: true,
          resident: { select: { fullName: true } },
        },
      });

      if (existing.length !== ids.length) {
        throw Object.assign(
          new Error("One or more bookings were not found."),
          { statusCode: 404 },
        );
      }

      const bookingIds = existing.map((booking) => booking.id);

      await deleteBookingDependents(tx, bookingIds);
      await tx.booking.deleteMany({ where: { id: { in: bookingIds } } });

      const bedIds = [...new Set(existing.map((booking) => booking.bedId))];
      for (const bedId of bedIds) {
        await refreshBedStatus(tx, bedId);
      }

      return existing;
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "booking",
      description: `${bookings.length} bookings permanently deleted.`,
      before: bookings,
    });

    await notifyActor(req, {
      title: "Bookings deleted",
      message: `${bookings.length} bookings were permanently deleted.`,
      type: "WARNING",
    });

    res.status(200).json({
      message: `${bookings.length} bookings deleted successfully.`,
      deleted: bookings.length,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Bulk delete bookings error:", error);
    sendError(res, 500, "Failed to delete bookings.");
  }
}

export async function archiveBooking(
  req: AuthRequest,
  res: Response
): Promise<void> {
  const actor = await getActorOrRespond(req, res);
  if (!actor) return;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const booking = await tx.booking.findFirst({
        where: {
          id: req.params.id as string,
          ...getSiteBookingFilter(actor),
        },
      });

      if (!booking) {
        throw Object.assign(new Error("Booking not found."), {
          statusCode: 404,
        });
      }

      if (booking.status !== BookingStatus.CHECKED_OUT) {
        throw Object.assign(
          new Error("Only checked-out bookings can be archived."),
          { statusCode: 409 }
        );
      }

      const updated = await tx.booking.updateMany({
        where: {
          id: booking.id,
          status: BookingStatus.CHECKED_OUT,
        },
        data: {
          status: BookingStatus.ARCHIVED,
          archivedAt: new Date(),
        },
      });

      if (updated.count !== 1) {
        throw Object.assign(
          new Error("The booking was changed by another request."),
          { statusCode: 409 }
        );
      }

      await createBookingEvent(tx, {
        bookingId: booking.id,
        actorUserId: req.userId!,
        action: "booking_archived",
        description: "Checked-out booking archived.",
      });

      return tx.booking.findUniqueOrThrow({
        where: { id: booking.id },
      });
    });

    await auditBooking(req, actor, {
      bookingId: result.id,
      action: "booking_archived",
      description: "Booking archived.",
    });

    await notifyActor(req, {
      title:"Booking Archived",
      message: `Booking ${result.bookingNumber} successfully archived`,
      type: "SUCCESS"
    })

    res.status(200).json({
      message: "Booking archived successfully.",
      data: result,
    });
  } catch (error) {
    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 0;

    if (statusCode) {
      sendError(res, statusCode, (error as Error).message);
      return;
    }

    console.error("Archive booking error:", error);
    sendError(res, 500, "Failed to archive booking.");
  }
}

