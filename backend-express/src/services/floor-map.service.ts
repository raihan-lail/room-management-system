import { prisma } from "../lib/prisma.js";
import type { Prisma } from "../generated/prisma/client.js";

import type {
  MapObjectType,
  FloorMap,
  FloorMapObject,
  Employee,
} from "../generated/prisma/client.js";
import { isGlobalSuperadmin } from "../utils/actor.js";
import type { Actor } from "../utils/actor.js";

/**
 * Input received from the frontend when saving a floor map.
 */
export interface FloorMapObjectInput {
  id?: string;

  type: MapObjectType;

  roomId?: string | null;
  bedId?: string | null;

  x: number;
  y: number;
  width: number;
  height: number;

  rotation?: number;
  zIndex?: number;

  label?: string | null;
}

export interface UpdateFloorMapInput {
  version: number;

  width: number;
  height: number;

  backgroundImage?: string | null;

  objects: FloorMapObjectInput[];
}

type FloorMapActor = Pick<Actor, "siteId" | "roles"> & {
  activeSiteId?: string;
};

const rotatePoint = (x: number, y: number, degrees: number) => {
  if (!degrees) return { x, y };

  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  return {
    x: x * cos - y * sin,
    y: x * sin + y * cos,
  };
};

interface RoomMapObject {
  id: string;
  floorMapId: string;
  roomId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
}

interface BedMapObject {
  bedId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BedLayout {
  data: Prisma.FloorMapObjectCreateManyInput[];
  width: number;
  height: number;
}

class FloorMapService {
  /**
   * =========================================================
   * GET FLOOR MAP
   * =========================================================
   *
   * If the floor does not have a FloorMap yet,
   * create an empty/default map.
   */
  async getFloorMap(
    floorId: string,
    actor: FloorMapActor
  ) {
    const floor = await this.getFloorAndCheckScope(
      floorId,
      actor
    );

    let floorMap = await prisma.floorMap.findUnique({
      where: {
        floorId: floor.id,
      },

      include: {
        objects: {
          include: {
            room: true,
            bed: true,
          },

          orderBy: [
            {
              zIndex: "asc",
            },
            {
              createdAt: "asc",
            },
          ],
        },
      },
    });

    /**
     * Lazy creation.
     *
     * If the floor has never had a map before,
     * create the default map.
     */
    if (!floorMap) {
      floorMap = await prisma.floorMap.create({
        data: {
          floorId: floor.id,
          width: 1200,
          height: 800,
          version: 1,
        },

        include: {
          objects: {
            include: {
              room: true,
              bed: true,
            },

            orderBy: [
              {
                zIndex: "asc",
              },
              {
                createdAt: "asc",
              },
            ],
          },
        },
      });
    }

    /**
     * Floor maps store one BED object per bed inside a placed
     * ROOM object. Rooms whose bed objects are missing (for
     * example rooms edited before the sync existed) are
     * repaired here so the map always matches the bed count.
     */
    if (await this.reconcileRoomBeds(floorMap.id)) {
      floorMap =
        (await prisma.floorMap.findUnique({
          where: { id: floorMap.id },

          include: {
            objects: {
              include: {
                room: true,
                bed: true,
              },

              orderBy: [
                {
                  zIndex: "asc",
                },
                {
                  createdAt: "asc",
                },
              ],
            },
          },
        })) ?? floorMap;
    }

    return floorMap;
  }

  /**
   * =========================================================
   * UPDATE FLOOR MAP
   * =========================================================
   *
   * The frontend sends the complete layout.
   *
   * We replace the existing objects inside a transaction.
   */
  async updateFloorMap(
    floorId: string,
    data: UpdateFloorMapInput,
    actor: FloorMapActor
  ) {
    const floor = await this.getFloorAndCheckScope(
      floorId,
      actor
    );

    /**
     * Validate the general map data before touching DB.
     */
    this.validateMapDimensions(
      data.width,
      data.height
    );

    /**
     * Validate every map object.
     */
    await this.validateMapObjects(
      floor.id,
      data.objects
    );

    /**
     * Get the current map.
     */
    const currentMap = await prisma.floorMap.findUnique({
      where: {
        floorId: floor.id,
      },
    });

    /**
     * Normally the map should already exist because GET
     * creates it.
     *
     * But we still handle the case where PUT is the first
     * request.
     */
    if (!currentMap) {
      return this.createInitialMap(
        floor.id,
        data
      );
    }

    /**
     * Optimistic concurrency check.
     *
     * Example:
     *
     * frontend version = 3
     * database version = 4
     *
     * => somebody else already changed the map.
     */
    if (currentMap.version !== data.version) {
      throw new Error(
        "FLOOR_MAP_VERSION_CONFLICT"
      );
    }

    /**
     * Everything below must succeed or everything rolls back.
     */
    const updatedMap =
      await prisma.$transaction(async (tx) => {
        /**
         * 1. Update the FloorMap itself.
         */
        await tx.floorMap.update({
          where: {
            id: currentMap.id,
          },

          data: {
            width: data.width,
            height: data.height,
            backgroundImage:
              data.backgroundImage ?? null,

            /**
             * Increment version after successful save.
             */
            version: {
              increment: 1,
            },
          },
        });

        /**
         * 2. Remove the old layout objects.
         */
        await tx.floorMapObject.deleteMany({
          where: {
            floorMapId: currentMap.id,
          },
        });

        /**
         * 3. Insert the new complete layout.
         */
        if (data.objects.length > 0) {
          await tx.floorMapObject.createMany({
            data: data.objects.map((object) => ({
              floorMapId: currentMap.id,

              type: object.type,

              roomId:
                object.roomId ?? null,

              bedId:
                object.bedId ?? null,

              x: object.x,
              y: object.y,

              width: object.width,
              height: object.height,

              rotation:
                object.rotation ?? 0,

              zIndex:
                object.zIndex ?? 0,

              label:
                object.label ?? null,
            })),
          });
        }

        /**
         * 4. Return the complete updated map.
         */
        return tx.floorMap.findUnique({
          where: {
            id: currentMap.id,
          },

          include: {
            objects: {
              include: {
                room: true,
                bed: true,
              },

              orderBy: [
                {
                  zIndex: "asc",
                },
                {
                  createdAt: "asc",
                },
              ],
            },
          },
        });
      });

    if (!updatedMap) {
      throw new Error(
        "Failed to retrieve updated floor map"
      );
    }

    return updatedMap;
  }

  /**
   * =========================================================
   * SYNC ROOM BEDS ON FLOOR MAP
   * =========================================================
   *
   * Floor maps store one BED object per bed inside a placed
   * ROOM object. When a room gains beds, this adds matching
   * map objects so the floor plan shows the new bed count.
   * Removed beds have their map objects deleted by the
   * caller before the beds are removed.
   */
  async syncRoomBeds(
    tx: Prisma.TransactionClient,
    params: {
      roomId: string;
      floorId: string;
      beds: { id: string }[];
    }
  ) {
    if (params.beds.length === 0) return;

    const roomObject = await tx.floorMapObject.findFirst({
      where: {
        type: "ROOM",
        roomId: params.roomId,
        floorMap: { floorId: params.floorId },
      },
      select: {
        id: true,
        floorMapId: true,
        roomId: true,
        x: true,
        y: true,
        width: true,
        height: true,
        rotation: true,
        zIndex: true,
      },
    });

    /**
     * The room is not placed on its floor map, so there is
     * nothing to update.
     */
    if (!roomObject) return;

    const allocation = await tx.roomAllocation.findUnique({
      where: { roomId: params.roomId },
      select: { id: true },
    });

    /**
     * Allocated rooms deliberately have no bed objects on the
     * map, so there is nothing to sync.
     */
    if (allocation) return;

    const bedObjects = await tx.floorMapObject.findMany({
      where: {
        floorMapId: roomObject.floorMapId,
        type: "BED",
        bed: { roomId: params.roomId },
      },
      select: {
        bedId: true,
        x: true,
        y: true,
        width: true,
        height: true,
      },
    });

    const layout = this.buildBedLayout(
      roomObject,
      bedObjects,
      params.beds
    );

    await tx.floorMapObject.createMany({ data: layout.data });

    if (
      layout.width > roomObject.width ||
      layout.height > roomObject.height
    ) {
      await tx.floorMapObject.update({
        where: { id: roomObject.id },
        data: {
          width: layout.width,
          height: layout.height,
        },
      });
    }

    /**
     * Bump the version so an open map editor reloads instead
     * of overwriting the new bed objects with its old draft.
     */
    await tx.floorMap.update({
      where: { id: roomObject.floorMapId },
      data: { version: { increment: 1 } },
    });
  }

  /**
   * =========================================================
   * REPAIR PLACED ROOMS
   * =========================================================
   *
   * Adds any missing bed objects for rooms already placed on
   * a floor map. This repairs maps created before bed syncing
   * existed and keeps the map consistent with the room's beds.
   */
  private async reconcileRoomBeds(
    floorMapId: string
  ): Promise<boolean> {
    const roomObjects = await prisma.floorMapObject.findMany({
      where: {
        floorMapId,
        type: "ROOM",
        roomId: { not: null },
      },
      select: {
        id: true,
        floorMapId: true,
        roomId: true,
        x: true,
        y: true,
        width: true,
        height: true,
        rotation: true,
        zIndex: true,
      },
    });

    const roomIds = roomObjects
      .map((room) => room.roomId)
      .filter((roomId): roomId is string => Boolean(roomId));

    if (roomIds.length === 0) return false;

    const allocations = await prisma.roomAllocation.findMany({
      where: { roomId: { in: roomIds } },
      select: { roomId: true },
    });
    const allocatedRoomIds = new Set(
      allocations.map((allocation) => allocation.roomId)
    );
    const placedRooms = roomObjects.filter(
      (room) => room.roomId && !allocatedRoomIds.has(room.roomId)
    );

    if (placedRooms.length === 0) return false;

    const beds = await prisma.bed.findMany({
      where: {
        roomId: {
          in: placedRooms.map((room) => room.roomId as string),
        },
      },
      select: { id: true, roomId: true },
    });

    if (beds.length === 0) return false;

    const bedObjects = await prisma.floorMapObject.findMany({
      where: {
        floorMapId,
        type: "BED",
        bedId: { in: beds.map((bed) => bed.id) },
      },
      select: {
        bedId: true,
        x: true,
        y: true,
        width: true,
        height: true,
      },
    });

    const placedBedIds = new Set(
      bedObjects.map((object) => object.bedId)
    );
    const missingByRoom = new Map<string, { id: string }[]>();

    for (const bed of beds) {
      if (placedBedIds.has(bed.id)) continue;

      const missing = missingByRoom.get(bed.roomId) ?? [];
      missing.push({ id: bed.id });
      missingByRoom.set(bed.roomId, missing);
    }

    if (missingByRoom.size === 0) return false;

    return prisma.$transaction(async (tx) => {
      /**
       * Serialize repairs for this map so concurrent loads
       * cannot insert the same bed object twice.
       */
      await tx.$queryRaw`
        SELECT id FROM "FloorMap" WHERE id = ${floorMapId} FOR UPDATE
      `;

      let changed = false;

      for (const roomObject of placedRooms) {
        if (!roomObject.roomId) continue;

        const roomBedIds = beds
          .filter((bed) => bed.roomId === roomObject.roomId)
          .map((bed) => bed.id);

        const currentObjects =
          await tx.floorMapObject.findMany({
            where: {
              floorMapId,
              type: "BED",
              bedId: { in: roomBedIds },
            },
            select: {
              bedId: true,
              x: true,
              y: true,
              width: true,
              height: true,
            },
          });

        const currentBedIds = new Set(
          currentObjects.map((object) => object.bedId)
        );
        const missing = roomBedIds
          .filter((bedId) => !currentBedIds.has(bedId))
          .map((bedId) => ({ id: bedId }));

        if (missing.length === 0) continue;

        const layout = this.buildBedLayout(
          roomObject,
          currentObjects,
          missing
        );

        await tx.floorMapObject.createMany({ data: layout.data });

        if (
          layout.width > roomObject.width ||
          layout.height > roomObject.height
        ) {
          await tx.floorMapObject.update({
            where: { id: roomObject.id },
            data: {
              width: layout.width,
              height: layout.height,
            },
          });
        }

        changed = true;
      }

      if (changed) {
        await tx.floorMap.update({
          where: { id: floorMapId },
          data: { version: { increment: 1 } },
        });
      }

      return changed;
    });
  }

  /**
   * =========================================================
   * LAY OUT BED OBJECTS
   * =========================================================
   *
   * Places new bed objects after the room's existing beds,
   * matching their size and spacing, and grows the room so
   * every new bed stays inside it.
   */
  private buildBedLayout(
    roomObject: RoomMapObject,
    bedObjects: BedMapObject[],
    beds: { id: string }[]
  ): BedLayout {
    const rotation = roomObject.rotation ?? 0;

    /**
     * Only beds that sit inside the room are laid out as its
     * children; standalone beds keep their own positions.
     */
    const children = bedObjects
      .map((bed) => {
        const local = rotatePoint(
          bed.x - roomObject.x,
          bed.y - roomObject.y,
          -rotation
        );

        return {
          x: local.x,
          y: local.y,
          width: bed.width,
          height: bed.height,
        };
      })
      .filter(
        (bed) =>
          bed.x + bed.width / 2 >= 0 &&
          bed.y + bed.height / 2 >= 0 &&
          bed.x + bed.width / 2 <= roomObject.width &&
          bed.y + bed.height / 2 <= roomObject.height
      );

    const [firstChild] = children;
    const bedWidth = firstChild?.width ?? 90;
    const bedHeight = firstChild?.height ?? 48;

    let columnStep = bedWidth + 12;
    let rowStep = bedHeight + 8;
    let rowStartX = 12;
    let cursorX = 12;
    let cursorY = 36;

    if (children.length > 0) {
      const sorted = [...children].sort(
        (a, b) => a.y - b.y || a.x - b.x
      );
      const rows: {
        x: number;
        y: number;
        width: number;
        height: number;
      }[][] = [];

      for (const bed of sorted) {
        const row = rows[rows.length - 1];

        if (
          row &&
          Math.abs(row[0].y - bed.y) <= Math.max(1, bedHeight / 4)
        ) {
          row.push(bed);
        } else {
          rows.push([bed]);
        }
      }

      const lastRow = [...rows[rows.length - 1]].sort(
        (a, b) => a.x - b.x
      );
      const previousRow = rows[rows.length - 2]
        ? [...rows[rows.length - 2]].sort((a, b) => a.x - b.x)
        : null;

      if (lastRow.length >= 2) {
        const measured = lastRow[1].x - lastRow[0].x;
        if (measured > 0) columnStep = measured;
      }

      if (previousRow) {
        const measured = lastRow[0].y - previousRow[0].y;
        if (measured > 0) rowStep = measured;
      }

      const lastBed = lastRow[lastRow.length - 1];

      rowStartX = lastRow[0].x;
      cursorX = lastBed.x + columnStep;
      cursorY = lastBed.y;
    }

    let requiredWidth = roomObject.width;
    let requiredHeight = roomObject.height;

    const data = beds.map((bed) => {
      if (
        cursorX + bedWidth + 12 > roomObject.width &&
        cursorX > rowStartX + 0.5
      ) {
        cursorX = rowStartX;
        cursorY += rowStep;
      }

      const local = { x: cursorX, y: cursorY };
      const world = rotatePoint(local.x, local.y, rotation);

      cursorX += columnStep;

      requiredWidth = Math.max(requiredWidth, local.x + bedWidth + 12);
      requiredHeight = Math.max(
        requiredHeight,
        local.y + bedHeight + 12
      );

      return {
        floorMapId: roomObject.floorMapId,
        type: "BED" as const,
        bedId: bed.id,
        x: roomObject.x + world.x,
        y: roomObject.y + world.y,
        width: bedWidth,
        height: bedHeight,
        rotation: 0,
        zIndex: (roomObject.zIndex ?? 0) + 1,
      };
    });

    return {
      data,
      width: requiredWidth,
      height: requiredHeight,
    };
  }

  /**
   * =========================================================
   * CREATE INITIAL MAP
   * =========================================================
   *
   * Used if PUT happens before GET created the map.
   */
  private async createInitialMap(
    floorId: string,
    data: UpdateFloorMapInput
  ) {
    return prisma.$transaction(
      async (tx) => {
        const floorMap =
          await tx.floorMap.create({
            data: {
              floorId,

              width: data.width,
              height: data.height,

              backgroundImage:
                data.backgroundImage ?? null,

              version: 1,
            },
          });

        if (data.objects.length > 0) {
          await tx.floorMapObject.createMany({
            data: data.objects.map(
              (object) => ({
                floorMapId:
                  floorMap.id,

                type:
                  object.type,

                roomId:
                  object.roomId ?? null,

                bedId:
                  object.bedId ?? null,

                x: object.x,
                y: object.y,

                width:
                  object.width,

                height:
                  object.height,

                rotation:
                  object.rotation ?? 0,

                zIndex:
                  object.zIndex ?? 0,

                label:
                  object.label ?? null,
              })
            ),
          });
        }

        return tx.floorMap.findUnique({
          where: {
            id: floorMap.id,
          },

          include: {
            objects: {
              include: {
                room: true,
                bed: true,
              },

              orderBy: [
                {
                  zIndex: "asc",
                },
                {
                  createdAt: "asc",
                },
              ],
            },
          },
        });
      }
    );
  }

  /**
   * =========================================================
   * GET FLOOR + CHECK SITE SCOPE
   * =========================================================
   */
  private async getFloorAndCheckScope(
    floorId: string,
    actor: FloorMapActor
  ) {
    /**
     * Adjust this include according to your actual
     * Floor -> Location -> Site schema.
     */
    const floor =
      await prisma.floor.findUnique({
        where: {
          id: floorId,
        },

        include: {
          location: {
            include: {
              site: true,
            },
          },
        },
      });

    if (!floor) {
      throw new Error(
        "FLOOR_NOT_FOUND"
      );
    }

    /**
     * Global superadmin can access every site.
     *
     * Otherwise employee must belong to the same site.
     */
    if (!isGlobalSuperadmin(actor)) {
      const floorSiteId =
        floor.location.siteId;

      if (
        !actor.siteId ||
        floorSiteId !== actor.siteId
      ) {
        throw new Error(
          "FORBIDDEN_FLOOR_SCOPE"
        );
      }
    }

    return floor;
  }

  /**
   * =========================================================
   * VALIDATE MAP DIMENSIONS
   * =========================================================
   */
  private validateMapDimensions(
    width: number,
    height: number
  ) {
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height)
    ) {
      throw new Error(
        "INVALID_MAP_DIMENSIONS"
      );
    }

    if (width <= 0 || height <= 0) {
      throw new Error(
        "INVALID_MAP_DIMENSIONS"
      );
    }

    /**
     * Optional maximum.
     *
     * Prevent someone from accidentally creating
     * an enormous canvas.
     */
    if (
      width > 10000 ||
      height > 10000
    ) {
      throw new Error(
        "MAP_DIMENSIONS_TOO_LARGE"
      );
    }
  }

  /**
   * =========================================================
   * VALIDATE MAP OBJECTS
   * =========================================================
   */
  private async validateMapObjects(
    floorId: string,
    objects: FloorMapObjectInput[]
  ) {
    /**
     * Maximum number of objects.
     *
     * Optional but useful protection.
     */
    if (objects.length > 1000) {
      throw new Error(
        "TOO_MANY_MAP_OBJECTS"
      );
    }

    for (const object of objects) {
      this.validateObjectGeometry(
        object
      );

      switch (object.type) {
        case "ROOM":
          await this.validateRoomObject(
            floorId,
            object
          );
          break;

        case "BED":
          await this.validateBedObject(
            floorId,
            object
          );
          break;

        case "WALL":
        case "DOOR":
        case "STAIR":
        case "ELEVATOR":
        case "LABEL":
          this.validateStaticObject(
            object
          );
          break;

        default:
          throw new Error(
            `INVALID_MAP_OBJECT_TYPE`
          );
      }
    }
  }

  /**
   * =========================================================
   * VALIDATE GEOMETRY
   * =========================================================
   */
  private validateObjectGeometry(
    object: FloorMapObjectInput
  ) {
    const values = [
      object.x,
      object.y,
      object.width,
      object.height,
      object.rotation ??
        0,
      object.zIndex ??
        0,
    ];

    if (
      values.some(
        (value) =>
          !Number.isFinite(value)
      )
    ) {
      throw new Error(
        "INVALID_MAP_OBJECT_GEOMETRY"
      );
    }

    if (
      object.width <= 0 ||
      object.height <= 0
    ) {
      throw new Error(
        "INVALID_MAP_OBJECT_SIZE"
      );
    }
  }

  /**
   * =========================================================
   * ROOM OBJECT
   * =========================================================
   */
  private async validateRoomObject(
    floorId: string,
    object: FloorMapObjectInput
  ) {
    if (!object.roomId) {
      throw new Error(
        "ROOM_OBJECT_REQUIRES_ROOM_ID"
      );
    }

    if (object.bedId) {
      throw new Error(
        "ROOM_OBJECT_CANNOT_HAVE_BED_ID"
      );
    }

    /**
     * Important:
     *
     * The Room must actually belong to
     * the floor being edited.
     *
     * This relation path may need to be adjusted
     * to your exact Prisma schema.
     */
    const room =
      await prisma.room.findFirst({
        where: {
          id: object.roomId,

          floorId,
        },
      });

    if (!room) {
      throw new Error(
        "ROOM_NOT_IN_FLOOR"
      );
    }
  }

  /**
   * =========================================================
   * BED OBJECT
   * =========================================================
   */
  private async validateBedObject(
    floorId: string,
    object: FloorMapObjectInput
  ) {
    if (!object.bedId) {
      throw new Error(
        "BED_OBJECT_REQUIRES_BED_ID"
      );
    }

    if (object.roomId) {
      throw new Error(
        "BED_OBJECT_CANNOT_HAVE_ROOM_ID"
      );
    }

    /**
     * This assumes your Bed model has a
     * direct floorId relation.
     *
     * If your actual hierarchy is:
     *
     * Bed -> Room -> Floor
     *
     * change this query accordingly.
     */
    const bed =
      await prisma.bed.findFirst({
        where: {
          id: object.bedId,

          room: {
            floorId,
          },
        },
      });

    if (!bed) {
      throw new Error(
        "BED_NOT_IN_FLOOR"
      );
    }
  }

  /**
   * =========================================================
   * STATIC OBJECT
   * =========================================================
   */
  private validateStaticObject(
    object: FloorMapObjectInput
  ) {
    if (
      object.roomId ||
      object.bedId
    ) {
      throw new Error(
        "STATIC_MAP_OBJECT_CANNOT_REFERENCE_ROOM_OR_BED"
      );
    }
  }
}

export default new FloorMapService();
