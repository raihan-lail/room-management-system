import type { Request, Response } from "express";

import floorMapService from "../services/floor-map.service.js";
import { getActorOrRespond } from "../utils/actor.js";
import { prisma } from "../lib/prisma.js";
import { notifyActor } from "../services/notification.service.js";
import { auditActor } from "../services/audit.service.js";

export async function getFloorMap(
  req: Request,
  res: Response
) {
  try {
    const floorId = req.params.floorId;

    if (typeof floorId !== "string" || !floorId) {
      return res.status(400).json({
        success: false,
        message: "Floor ID is required",
      });
    }

    const actor = await getActorOrRespond(req, res);

    if (!actor) {
      return;
    }

    const floorMap =
      await floorMapService.getFloorMap(
        floorId,
        actor
      );

    return res.status(200).json({
      success: true,
      data: floorMap,
    });
  } catch (error) {
    console.error(
      "Get floor map error:",
      error
    );

    return handleFloorMapError(
      res,
      error
    );
  }
}

export async function updateFloorMap(
  req: Request,
  res: Response
) {
  try {
    const floorId = req.params.floorId;

    if (typeof floorId !== "string" || !floorId) {
      return res.status(400).json({
        success: false,
        message: "Floor ID is required",
      });
    }

    const actor = await getActorOrRespond(req, res);

    if (!actor) {
      return;
    }

    const data = req.body;

    const updatedFloorMap =
      await floorMapService.updateFloorMap(
        floorId,
        data,
        actor
      );

    if (!updatedFloorMap) {
      throw new Error(
        "Failed to retrieve updated floor map"
      );
    }

    const floor = await prisma.floor.findUnique({
      where: { id: floorId },
      select: { name: true },
    });

    const floorLabel = floor?.name ?? "Floor";

    await notifyActor(req, {
      title: "Floor Map Updated",
      message: `Floor map for ${floorLabel} was updated successfully.`,
      type: "INFO",
    });

    await auditActor(req, actor, {
      action: "update",
      resource: "floor_map",
      resourceId: updatedFloorMap.id,
      description: `Floor map for ${floorLabel} updated`,
      after: {
        floorId: updatedFloorMap.floorId,
        width: updatedFloorMap.width,
        height: updatedFloorMap.height,
        version: updatedFloorMap.version,
        objectCount: updatedFloorMap.objects.length,
      },
    });

    return res.status(200).json({
      success: true,
      message: "Floor map updated successfully",
      data: updatedFloorMap,
    });
  } catch (error) {
    console.error(
      "Update floor map error:",
      error
    );

    return handleFloorMapError(
      res,
      error
    );
  }
}


/**
 * =========================================================
 * FLOOR MAP ERROR HANDLER
 * =========================================================
 *
 * Converts service errors into HTTP responses.
 *
 * The service throws business/domain errors.
 * The controller decides how those errors should be
 * represented over HTTP.
 */
function handleFloorMapError(
  res: Response,
  error: unknown
) {
  if (!(error instanceof Error)) {
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }

  switch (error.message) {
    case "FLOOR_NOT_FOUND":
      return res.status(404).json({
        success: false,
        message: "Floor not found",
      });

    case "FLOOR_MAP_NOT_FOUND":
      return res.status(404).json({
        success: false,
        message: "Floor map not found",
      });

    case "FORBIDDEN_FLOOR_SCOPE":
      return res.status(403).json({
        success: false,
        message:
          "You do not have access to this floor",
      });

    case "FLOOR_MAP_VERSION_CONFLICT":
      return res.status(409).json({
        success: false,
        message:
          "Floor map was modified by another user. Please reload the map and try again.",
      });

    case "INVALID_MAP_DIMENSIONS":
      return res.status(400).json({
        success: false,
        message:
          "Invalid floor map dimensions",
      });

    case "MAP_DIMENSIONS_TOO_LARGE":
      return res.status(400).json({
        success: false,
        message:
          "Floor map dimensions are too large",
      });

    case "TOO_MANY_MAP_OBJECTS":
      return res.status(400).json({
        success: false,
        message:
          "Too many objects in the floor map",
      });

    case "INVALID_MAP_OBJECT_GEOMETRY":
      return res.status(400).json({
        success: false,
        message:
          "Invalid map object geometry",
      });

    case "INVALID_MAP_OBJECT_SIZE":
      return res.status(400).json({
        success: false,
        message:
          "Invalid map object size",
      });

    case "ROOM_OBJECT_REQUIRES_ROOM_ID":
      return res.status(400).json({
        success: false,
        message:
          "A room map object requires a roomId",
      });

    case "ROOM_OBJECT_CANNOT_HAVE_BED_ID":
      return res.status(400).json({
        success: false,
        message:
          "A room map object cannot have a bedId",
      });

    case "ROOM_NOT_IN_FLOOR":
      return res.status(400).json({
        success: false,
        message:
          "The specified room does not belong to this floor",
      });

    case "BED_OBJECT_REQUIRES_BED_ID":
      return res.status(400).json({
        success: false,
        message:
          "A bed map object requires a bedId",
      });

    case "BED_OBJECT_CANNOT_HAVE_ROOM_ID":
      return res.status(400).json({
        success: false,
        message:
          "A bed map object cannot have a roomId",
      });

    case "BED_NOT_IN_FLOOR":
      return res.status(400).json({
        success: false,
        message:
          "The specified bed does not belong to this floor",
      });

    case "STATIC_MAP_OBJECT_CANNOT_REFERENCE_ROOM_OR_BED":
      return res.status(400).json({
        success: false,
        message:
          "Static map objects cannot reference rooms or beds",
      });

    case "INVALID_MAP_OBJECT_TYPE":
      return res.status(400).json({
        success: false,
        message:
          "Invalid floor map object type",
      });

    default:
      return res.status(500).json({
        success: false,
        message:
          "Internal server error",
      });
  }
}
