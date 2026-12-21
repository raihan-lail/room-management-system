import type { Response } from "express";

import { prisma } from "../lib/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";
import {
  getActorOrRespond,
  isGlobalSuperadmin,
  handlePrismaError,
  NO_MATCHING_ID,
} from "../utils/actor.js";
import type { AuthRequest } from "../middleware/auth.middleware.js";

import { notifyActor } from "../services/notification.service.js";
import { auditActor } from "../services/audit.service.js";
import {
  allocationInclude,
  allocationSiteFilter,
  parsePositiveInt,
} from "../helpers/room-allocation.helper.js";
import * as XLSX from "xlsx";
import { normalizeHeader, textValue } from "../utils/excel.js";
import type {
  RoomAllocationImportRow,
  RoomAllocationRowError,
} from "../types/room-allocation.type.js";

// GET /api/room-allocations
export async function listRoomAllocations(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(100, parsePositiveInt(req.query.pageSize, 20));
    const purpose =
      typeof req.query.purpose === "string"
        ? req.query.purpose.trim()
        : "";
    const roomId =
      typeof req.query.roomId === "string" ? req.query.roomId : "";
    const locationId =
      typeof req.query.locationId === "string"
        ? req.query.locationId.trim()
        : "";
    const floorId =
      typeof req.query.floorId === "string" ? req.query.floorId.trim() : "";
    const search =
      typeof req.query.search === "string" ? req.query.search.trim() : "";

    const where: Prisma.RoomAllocationWhereInput = {
      ...allocationSiteFilter(actor, { locationId, floorId }),
      ...(purpose
        ? { purpose: { contains: purpose, mode: "insensitive" } }
        : {}),
      ...(roomId ? { roomId } : {}),
      ...(search
        ? {
            OR: [
              { purpose: { contains: search, mode: "insensitive" } },
              { description: { contains: search, mode: "insensitive" } },
              { notes: { contains: search, mode: "insensitive" } },
              {
                room: {
                  name: { contains: search, mode: "insensitive" },
                },
              },
            ],
          }
        : {}),
    };

    const [allocations, total] = await prisma.$transaction([
      prisma.roomAllocation.findMany({
        where,
        include: allocationInclude,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.roomAllocation.count({ where }),
    ]);

    return res.json({
      allocations,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    return handlePrismaError(error, res);
  }
}

// GET /api/room-allocations/:id
export async function getRoomAllocation(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const id = req.params.id as string;

    const allocation = await prisma.roomAllocation.findFirst({
      where: {
        id,
        ...allocationSiteFilter(actor),
      },
      include: allocationInclude,
    });

    if (!allocation) {
      return res.status(404).json({
        message: "Room allocation not found",
      });
    }

    return res.json({ allocation });
  } catch (error) {
    return handlePrismaError(error, res, {
      notFound: "Room allocation not found",
    });
  }
}

// POST /api/room-allocations
export async function createRoomAllocation(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const { roomId, purpose, description, notes } = req.body;

    if (
      typeof roomId !== "string" ||
      !roomId.trim() ||
      typeof purpose !== "string" ||
      !purpose.trim()
    ) {
      return res.status(400).json({
        message: "roomId and purpose are required",
      });
    }

    if (
      (description != null && typeof description !== "string") ||
      (notes != null && typeof notes !== "string")
    ) {
      return res.status(400).json({
        message: "description and notes must be strings",
      });
    }

    const room = await prisma.room.findFirst({
      where: {
        id: roomId,
        isBookable: false,
        ...(isGlobalSuperadmin(actor)
          ? {}
          : {
              floor: {
                location: {
                  siteId: actor.siteId ?? NO_MATCHING_ID,
                },
              },
            }),
      },
      select: {
        id: true,
        name: true,
        isBookable: true,
      },
    });

    if (!room) {
      return res.status(400).json({
        message:
          "Room not found, inaccessible, or bookable. Only non-bookable rooms can be allocated.",
      });
    }

    const allocation = await prisma.roomAllocation.create({
      data: {
        roomId: room.id,
        purpose: purpose.trim(),
        description: description?.trim() || null,
        notes: notes?.trim() || null,
      },
      include: allocationInclude,
    });

    await notifyActor(req, {
      title: "Room Allocated",
      message: `Room ${room.name} was allocated for ${allocation.purpose}.`,
      type: "SUCCESS",
    });

    await auditActor(req, actor, {
      action: "create",
      resource: "room_allocation",
      resourceId: allocation.id,
      description: `Room ${room.name} allocated for ${allocation.purpose}`,
      after: allocation,
    });

    return res.status(201).json({
      message: "Room allocation created successfully",
      allocation,
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      duplicate: "This room already has an allocation",
      conflict: "Cannot create an allocation for this room",
      notFound: "Room not found",
    });
  }
}

// PATCH /api/room-allocations/:id
export async function updateRoomAllocation(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const id = req.params.id as string;
    const { roomId, purpose, description, notes } = req.body;

    const before = await prisma.roomAllocation.findFirst({
      where: {
        id,
        ...allocationSiteFilter(actor),
      },
      include: allocationInclude,
    });

    if (!before) {
      return res.status(404).json({
        message: "Room allocation not found",
      });
    }

    if (
      roomId !== undefined &&
      (typeof roomId !== "string" || !roomId.trim())
    ) {
      return res.status(400).json({
        message: "roomId must be a non-empty string",
      });
    }

    if (
      purpose !== undefined &&
      (typeof purpose !== "string" || !purpose.trim())
    ) {
      return res.status(400).json({
        message: "purpose must be a non-empty string",
      });
    }

    if (
      (description !== undefined &&
        description !== null &&
        typeof description !== "string") ||
      (notes !== undefined && notes !== null && typeof notes !== "string")
    ) {
      return res.status(400).json({
        message: "description and notes must be strings or null",
      });
    }

    const targetRoomId: string = roomId ?? before.roomId;

    if (targetRoomId !== before.roomId) {
      const targetRoom = await prisma.room.findFirst({
        where: {
          id: targetRoomId,
          isBookable: false,
          ...(isGlobalSuperadmin(actor)
            ? {}
            : {
                floor: {
                  location: {
                    siteId: actor.siteId ?? NO_MATCHING_ID,
                  },
                },
              }),
        },
        select: { id: true, name: true },
      });

      if (!targetRoom) {
        return res.status(400).json({
          message:
            "Target room not found, inaccessible, or bookable. Only non-bookable rooms can be allocated.",
        });
      }
    }

    const allocation = await prisma.roomAllocation.update({
      where: { id },
      data: {
        ...(roomId !== undefined ? { roomId: targetRoomId } : {}),
        ...(purpose !== undefined ? { purpose: purpose.trim() } : {}),
        ...(description !== undefined
          ? { description: description?.trim() || null }
          : {}),
        ...(notes !== undefined ? { notes: notes?.trim() || null } : {}),
      },
      include: allocationInclude,
    });

    await notifyActor(req, {
      title: "Room Allocation Updated",
      message: `Room allocation for ${allocation.room.name} was updated successfully.`,
      type: "INFO",
    });

    await auditActor(req, actor, {
      action: "update",
      resource: "room_allocation",
      resourceId: allocation.id,
      description: `Room allocation updated for room ${allocation.room.name}`,
      before,
      after: allocation,
    });

    return res.json({
      message: "Room allocation updated successfully",
      allocation,
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      duplicate: "The target room already has an allocation",
      conflict: "Cannot update this room allocation",
      notFound: "Room allocation not found",
    });
  }
}

// DELETE /api/room-allocations/:id
export async function deleteRoomAllocation(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    const id = req.params.id as string;

    const allocation = await prisma.roomAllocation.findFirst({
      where: {
        id,
        ...allocationSiteFilter(actor),
      },
      include: allocationInclude,
    });

    if (!allocation) {
      return res.status(404).json({
        message: "Room allocation not found",
      });
    }

    await prisma.roomAllocation.delete({
      where: { id: allocation.id },
    });

    await notifyActor(req, {
      title: "Room Allocation Deleted",
      message: `The ${allocation.purpose} allocation for room ${allocation.room.name} was deleted successfully.`,
      type: "WARNING",
    });

    await auditActor(req, actor, {
      action: "delete",
      resource: "room_allocation",
      resourceId: allocation.id,
      description: `Room allocation for ${allocation.room.name} (${allocation.purpose}) deleted`,
      before: allocation,
    });

    return res.json({
      message: "Room allocation deleted successfully",
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      conflict: "Cannot delete this room allocation",
      notFound: "Room allocation not found",
    });
  }
}

// POST /api/room-allocation/import
export async function importRoomAllocationsFromExcel(
  req: AuthRequest,
  res: Response,
) {
  try {
    const actor = await getActorOrRespond(req, res);
    if (!actor) return;

    if (!req.file) {
      return res.status(400).json({
        message: "Please upload an Excel file.",
      });
    }

    if (!req.file.originalname.toLowerCase().endsWith(".xlsx")) {
      return res.status(400).json({
        message: "Only .xlsx Excel files are supported.",
      });
    }

    let rawRows: Record<string, unknown>[];

    try {
      const workbook = XLSX.read(req.file.buffer, {
        type: "buffer",
        cellDates: false,
      });

      const firstSheetName = workbook.SheetNames[0];

      if (!firstSheetName) {
        return res.status(400).json({
          message: "The Excel file does not contain a worksheet.",
        });
      }

      rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
        workbook.Sheets[firstSheetName],
        { defval: "" },
      );
    } catch {
      return res.status(400).json({
        message: "Unable to read the Excel file.",
      });
    }

    if (rawRows.length === 0) {
      return res.status(400).json({
        message: "The Excel worksheet contains no data rows.",
      });
    }

    if (rawRows.length > 1000) {
      return res.status(400).json({
        message: "A maximum of 1,000 room allocations can be imported per file.",
      });
    }

    const normalizedRows = rawRows.map((raw) => {
      const normalized: Record<string, unknown> = {};

      for (const [key, value] of Object.entries(raw)) {
        normalized[normalizeHeader(key)] = value;
      }

      return normalized;
    });

    const requiredHeaders = [
      "site",
      "location",
      "floor",
      "roomname",
      "allocationpurpose",
    ];

    const actualHeaders = new Set(
      Object.keys(normalizedRows[0] ?? {}),
    );

    const missingHeaders = requiredHeaders.filter(
      (header) => !actualHeaders.has(header),
    );

    if (missingHeaders.length > 0) {
      return res.status(400).json({
        message: "The Excel file is missing required columns.",
        missingColumns: missingHeaders,
        requiredColumns: requiredHeaders,
      });
    }

    const errors: RoomAllocationRowError[] = [];
    const parsedRows: RoomAllocationImportRow[] = [];
    const rowKeys = new Set<string>();

    for (let index = 0; index < normalizedRows.length; index++) {
      const raw = normalizedRows[index];
      const excelRow = index + 2;

      const siteName = textValue(raw.site);
      const locationName = textValue(raw.location);
      const floorName = textValue(raw.floor);
      const roomName = textValue(raw.roomname);
      const purpose = textValue(raw.allocationpurpose);
      const description = textValue(raw.allocationdescription) || null;
      const notes = textValue(raw.notes) || null;

      const addError = (message: string) => {
        errors.push({
          row: excelRow,
          ...(roomName ? { roomName } : {}),
          message,
        });
      };

      if (!siteName) addError("Site is required.");
      if (!locationName) addError("Location is required.");
      if (!floorName) addError("Floor is required.");
      if (!roomName) addError("Room Name is required.");
      if (!purpose) addError("Allocation Purpose is required.");

      if (errors.some((error) => error.row === excelRow)) {
        continue;
      }

      const rowKey = [
        siteName.toLowerCase(),
        locationName.toLowerCase(),
        floorName.toLowerCase(),
        roomName.toLowerCase(),
      ].join("|");

      if (rowKeys.has(rowKey)) {
        addError("Duplicate room in this Excel file.");
        continue;
      }

      rowKeys.add(rowKey);

      parsedRows.push({
        siteName,
        locationName,
        floorName,
        roomName,
        purpose,
        description,
        notes,
        excelRow,
      });
    }

    // Resolve rooms within the actor's site scope.
    const rooms = await prisma.room.findMany({
      where: isGlobalSuperadmin(actor)
        ? {}
        : {
            floor: {
              location: {
                siteId: actor.siteId ?? NO_MATCHING_ID,
              },
            },
          },
      select: {
        id: true,
        name: true,
        isBookable: true,
        allocation: { select: { id: true } },
        floor: {
          select: {
            name: true,
            floorNumber: true,
            location: {
              select: {
                name: true,
                site: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    const roomByKey = new Map<string, (typeof rooms)[number] | null>();

    for (const room of rooms) {
      const sitePart = room.floor.location.site.name.toLowerCase();
      const locationPart = room.floor.location.name.toLowerCase();
      const roomPart = room.name.toLowerCase();
      const floorParts = new Set([
        room.floor.name.toLowerCase(),
        String(room.floor.floorNumber),
      ]);

      for (const floorPart of floorParts) {
        const key = [sitePart, locationPart, floorPart, roomPart].join("|");

        // If this key occurs more than once, mark it ambiguous.
        roomByKey.set(key, roomByKey.has(key) ? null : room);
      }
    }

    const resolvedRows: Array<{
      row: RoomAllocationImportRow;
      roomId: string;
    }> = [];

    for (const row of parsedRows) {
      const key = [
        row.siteName.toLowerCase(),
        row.locationName.toLowerCase(),
        row.floorName.toLowerCase(),
        row.roomName.toLowerCase(),
      ].join("|");

      const room = roomByKey.get(key);

      if (room === undefined) {
        errors.push({
          row: row.excelRow,
          roomName: row.roomName,
          message:
            "Room not found or inaccessible for this site, location, and floor.",
        });
        continue;
      }

      if (room === null) {
        errors.push({
          row: row.excelRow,
          roomName: row.roomName,
          message: "Room match is ambiguous for this site, location, and floor.",
        });
        continue;
      }

      if (room.isBookable) {
        errors.push({
          row: row.excelRow,
          roomName: row.roomName,
          message: "Only non-bookable rooms can be allocated.",
        });
        continue;
      }

      if (room.allocation) {
        errors.push({
          row: row.excelRow,
          roomName: row.roomName,
          message: "This room already has an allocation.",
        });
        continue;
      }

      resolvedRows.push({
        row,
        roomId: room.id,
      });
    }

    // All-or-nothing behavior: don't import if any row is invalid.
    if (errors.length > 0) {
      return res.status(400).json({
        message:
          "Import validation failed. No room allocations were created.",
        totalRows: rawRows.length,
        validRows: resolvedRows.length,
        errorCount: errors.length,
        errors,
      });
    }

    if (resolvedRows.length === 0) {
      return res.status(400).json({
        message: "There are no room allocations to import.",
      });
    }

    const createdAllocations = await prisma.$transaction(
      async (tx) => {
        const created = [];

        for (const { row, roomId } of resolvedRows) {
          const allocation = await tx.roomAllocation.create({
            data: {
              roomId,
              purpose: row.purpose,
              description: row.description,
              notes: row.notes,
            },
            include: allocationInclude,
          });

          created.push(allocation);
        }

        return created;
      },
      { maxWait: 10000, timeout: 60000 },
    );

    await notifyActor(req, {
      title: "Room Allocation Import Completed",
      message: `${createdAllocations.length} room allocations were imported successfully.`,
      type: "SUCCESS",
    });

    await auditActor(req, actor, {
      action: "import",
      resource: "room_allocation",
      description: `Imported ${createdAllocations.length} room allocations from an Excel file`,
      after: {
        filename: req.file.originalname,
        totalAllocations: createdAllocations.length,
      },
    });

    return res.status(201).json({
      message: "Room allocations imported successfully.",
      importedAllocations: createdAllocations.length,
    });
  } catch (error) {
    return handlePrismaError(error, res, {
      duplicate:
        "Import conflicts with an existing room allocation. No room allocations were imported.",
      conflict: "Unable to import room allocations because related records conflict.",
    });
  }
}