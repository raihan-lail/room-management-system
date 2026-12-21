import type { Prisma } from "../generated/prisma/client.js";
import { isGlobalSuperadmin, NO_MATCHING_ID } from "../utils/actor.js";

export function allocationSiteFilter(
  actor: {
    siteId: string | null;
    roles: Array<{ role: { name: string; siteId: string | null } }>;
  },
  filters: { locationId?: string; floorId?: string } = {},
): Prisma.RoomAllocationWhereInput {
  const siteId = isGlobalSuperadmin(actor)
    ? null
    : actor.siteId ?? NO_MATCHING_ID;

  const floorFilter: Prisma.FloorWhereInput = {
    ...(filters.floorId ? { id: filters.floorId } : {}),
    ...(filters.locationId ? { locationId: filters.locationId } : {}),
    ...(siteId ? { location: { siteId } } : {}),
  };

  const hasFilter =
    siteId !== null || Boolean(filters.floorId) || Boolean(filters.locationId);

  return hasFilter ? { room: { floor: floorFilter } } : {};
}

export function parsePositiveInt(value: unknown, fallback: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const allocationInclude = {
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
} satisfies Prisma.RoomAllocationInclude;
