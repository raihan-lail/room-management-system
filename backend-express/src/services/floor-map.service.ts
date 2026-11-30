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
